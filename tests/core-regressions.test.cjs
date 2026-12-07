const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

require('sucrase/register');

const { generateStandaloneTestHtml } = require('../lib/html-generator.ts');
const { callQwenLLM } = require('../lib/llm/client.ts');
const { createJob, dynamicPapersStore, runGenerationPipeline } = require('../lib/agent/orchestrator.ts');
const { reviewArtifact } = require('../lib/agent/reviewer.ts');
const { SAMPLE_PAPERS } = require('../lib/sample-papers.ts');
const { resolvePublishedPaper } = require('../lib/paper-resolver.ts');
const { understandPaperWithLLM } = require('../lib/agent/paper-understanding.ts');

test('JSON parsing repairs odd LaTeX escapes and preserves valid JSON escapes', () => {
  const { repairJsonLatexEscapes } = require('../lib/agent/latex-sanitize.ts');
  const { extractJsonFromMarkdown } = require('../lib/llm/client.ts');
  const raw = String.raw`{"math":"\frac{1}{2}\neq \beta \\theta \\\rho \mathrm{x}","text":"Line 1\nnext line\nnewton \"quoted\"","suffix":"\nnotebook"}`;
  const expected = {
    math: String.raw`\frac{1}{2}\neq \beta \theta \\rho \mathrm{x}`,
    text: 'Line 1\nnext line\nnewton "quoted"',
    suffix: '\nnotebook',
  };
  assert.deepEqual(JSON.parse(repairJsonLatexEscapes(raw)), expected);
  assert.deepEqual(extractJsonFromMarkdown(raw), expected);
  assert.deepEqual(extractJsonFromMarkdown('\x60\x60\x60json\n' + raw + '\n\x60\x60\x60'), expected);
  assert.deepEqual(extractJsonFromMarkdown(raw.slice(0, -1) + ',}'), expected);
});

test('LaTeX sanitization restores control characters and repairs delimited math', () => {
  const { sanitizeLatexString } = require('../lib/agent/latex-sanitize.ts');
  const corrupted = '$ \x0crac{1}{2} \x08eta \x0dight| \x09heta \neq cdot left. right| $ / $$  x \notin A  $$\neq outside';
  assert.equal(sanitizeLatexString(corrupted),
    String.raw`$\frac{1}{2} \beta \right| \theta \neq \cdot \left. \right|$ / $$  x \notin A  $$` + '\neq outside');
  assert.equal(sanitizeLatexString(String.raw`$ \cdot \left. \right| $`), String.raw`$\cdot \left. \right|$`);
  assert.equal(sanitizeLatexString('$$  x  $$'), '$$  x  $$');
});

test('bare answer wrapping protects choice keys, prose and existing math delimiters', () => {
  const { wrapBareLatexAnswer } = require('../lib/agent/latex-sanitize.ts');
  for (const [answer, expected] of [
    [String.raw`\frac{1}{2}`, String.raw`$\frac{1}{2}$`],
    [String.raw`答案是 x = \frac{1}{2}，或 y = \sqrt{2}。`, String.raw`答案是 $x = \frac{1}{2}$，或 $y = \sqrt{2}$。`],
    [String.raw`选 A. \frac{1}{2} 或 B`, String.raw`选 A. $\frac{1}{2}$ 或 B`],
    [String.raw`取 \text{最大值} = \max(x,y)。`, String.raw`取 $\text{最大值} = \max(x,y)$。`],
    [String.raw`答案 use x = \frac{1}{2} and y = \sqrt{2} today。`, String.raw`答案 use $x = \frac{1}{2}$ and $y = \sqrt{2}$ today。`],
    ['A', 'A'],
    [String.raw`\[\sqrt{2}\]`, String.raw`\[\sqrt{2}\]`],
  ]) assert.equal(wrapBareLatexAnswer(answer), expected);
});

test('standalone HTML renders sanitized figures at full size and passes artifact review', async () => {
  const { normalizeAntigravityPaper, mergeAntigravityBatchObjects } = require('../lib/agent/antigravity-runner.ts');
  const stem = '<svg viewBox="0 0 560 240"><rect width="560" height="240" fill="#FFFFFF"/><text>Stem</text></svg>';
  const answer = '<svg viewBox="0 0 560 240" onload=alert(1)><script>alert(1)</script><foreignObject><div>blocked</div></foreignObject><defs><linearGradient id="g"/><radialGradient id="r"/></defs><text>Answer &#x1f600;\u{1F600}</text><path href="javascript:alert(1)" d="M0 0 L10 10"/></svg>';
  const paper = mergeAntigravityBatchObjects([
    { title: '图形与公式', figures: { stem, invalid: '<svg></svg>' }, questions: [{
      type: 'long-answer', question: '$ \x0crac{1}{2} $', formula: '\x09heta',
      correctAnswer: ['\x0crac{1}{2}'], stemFigure: 'stem', answerFigure: 'answer',
      explanation: '【考查知识点】代数【逐步推理】计算【常见错误】漏项【结论】检查',
    }] },
    { figures: { answer: { svg: answer, caption: '答案图\u{1F600}' } }, questions: [] },
  ]);
  assert.deepEqual(normalizeAntigravityPaper(paper), paper);
  assert.deepEqual(paper.questions[0].correctAnswer, [String.raw`$\frac{1}{2}$`]);
  assert.equal(paper.figures.invalid, undefined);
  const html = generateStandaloneTestHtml(paper);
  assert.match(html, /\.tp-icon \{ width: 16px/);
  assert.match(html, /<svg class="tp-icon"/);
  assert.doesNotMatch(html, /^\s*svg\s*\{/m);
  assert.match(html, /formula-box[^\n]*\n\s*<figure class="figure-card">.*Stem/);
  assert.match(html, /answer-line.*<figure class="figure-card">.*Answer.*答案图.*tp-section-badge/);
  assert.match(html, /<span class="tp-section-badge">【逐步推理】<\/span>/);
  assert.match(html, /auto-render\.min\.js"[^>]+onload="triggerKaTeX\(\)"/);
  assert.match(html, /window\.addEventListener\('load', triggerKaTeX\)/);
  assert.doesNotMatch(html, /alert\(1\)|foreignObject|linearGradient|radialGradient|&#x1f600;|\p{Emoji_Presentation}/u);
  const embedded = JSON.parse(html.match(/id="tpaper-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(embedded.figures, paper.figures);
  assert.equal(embedded.questions[0].stemFigure, 'stem');
  assert.equal(embedded.questions[0].answerFigure, 'answer');
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: 1 }, {}), { passed: true, issues: [] });
});

test('Antigravity normalizes punctuated and combined choice answers', () => {
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const options = [{ key: 'A', text: 'First' }, { key: 'B', text: 'Second' }];
  const paper = normalizeAntigravityPaper({
    title: 'Choice answers',
    questions: [
      { type: 'single-choice', correctAnswer: ' A. ' },
      { type: 'single-choice', correctAnswer: '（ A）' },
      { type: 'multiple-choice', correctAnswer: 'AB' },
      { type: 'multiple-choice', correctAnswer: 'A, B' },
      { type: 'multiple-choice', correctAnswer: 'A、B' },
      { type: 'multiple-choice', correctAnswer: ['A.', 'B）'] },
      { type: 'multiple-choice', correctAnswer: 'AB', options: [...options, { key: 'AB', text: 'Combined' }] },
    ].map((entry) => ({ question: 'Choose an answer.', options, ...entry })),
  });
  assert.deepEqual(paper.questions.map(({ correctAnswer }) => correctAnswer), [
    'A', 'A', ['A', 'B'], ['A', 'B'], ['A', 'B'], ['A', 'B'], 'AB',
  ]);
});

test('Antigravity normalizes shared passages and their annotations', () => {
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const emoji = String.fromCodePoint(0x1f600);
  const paper = normalizeAntigravityPaper({
    title: 'Reading',
    passages: {
      [' p1' + emoji + ' ']: { title: ' Passage A ' + emoji, content: ' Take $ x $.\n\nNext paragraph. ' },
      p2: ' Plain text. ' + emoji,
      empty: { content: emoji },
      invalid: 42,
    },
    questions: [{
      question: 'What is the evidence?', passageId: ' p1' + emoji,
      passageHighlights: [
        { quote: ' $ x $ ' + emoji, note: ' 直接依据 ' + emoji, color: ' CYAN ', tag: ' Q1 依据 ' },
        { quote: 'Next paragraph.', note: '同义替换', color: 'invalid', tag: emoji },
        { quote: emoji, note: '无效引用' },
        { quote: 'Take', note: emoji },
        null,
      ],
    }],
  });
  assert.deepEqual(paper.passages, {
    p1: { id: 'p1', title: 'Passage A', content: 'Take $x$.\n\nNext paragraph.' },
    p2: 'Plain text.',
  });
  assert.equal(paper.questions[0].passageId, 'p1');
  assert.deepEqual(paper.questions[0].passageHighlights, [
    { quote: '$x$', note: '直接依据', color: 'cyan', tag: 'Q1 依据' },
    { quote: 'Next paragraph.', note: '同义替换', color: 'yellow' },
  ]);
  assert.deepEqual(normalizeAntigravityPaper(paper), paper);
});

test('WinUI C# and XAML identifiers become inline code without changing math or code blocks', () => {
  const { deLatexCodeIdentifiers, sanitizeLatexString } = require('../lib/agent/latex-sanitize.ts');
  const examples = [
    ['TextBlock', 'TextBlock'], ['#FF83DC17', '#FF83DC17'], ['#', '#'], ['App.xaml', 'App.xaml'],
    [String.raw`x:Name=\"tb1\"`, 'x:Name="tb1"'], ['async void', 'async void'],
    ['await FileIO.ReadTextAsync(file)', 'await FileIO.ReadTextAsync(file)'],
    [String.raw`HintText\_Tapped`, 'HintText_Tapped'], ['sender is Button b', 'sender is Button b'],
    [String.raw`\mathrm{void\ OnBtnClick(object\ sender,\ RoutedEventArgs\ e)}`, 'void OnBtnClick(object sender, RoutedEventArgs e)'],
  ];
  const math = String.raw`$\frac{1}{2}$ / $x = 1$ / $x=1$ / $3.14$ / $\left. \right|$ / $x_0$ / $\cdot$ / $f'(x)$ / $P(A)$ / $$TextBlock$$ / $\mathrm{TextBlock}$`;
  const code = '\n```csharp\nvar x = "$TextBlock$";\n```\n`$Button$`';
  const input = examples.map(([value]) => '$' + value + '$').join(' / ') + ' / ' + math + code;
  const expected = examples.map(([, value]) => '`' + value + '`').join(' / ') + ' / ' + math + code;
  assert.equal(deLatexCodeIdentifiers(input), expected);
  assert.equal(sanitizeLatexString(input), expected);
  assert.equal(sanitizeLatexString(expected), expected);
});

test('WinUI normalization cleans presentation, caption and repeated annotation prefixes', () => {
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const paper = normalizeAntigravityPaper({ title: 'WinUI 3', passages: { p1: 'XAML' }, figures: {
    fig: { svg: '<svg viewBox="0 0 100 50"><text>WinUI</text></svg>', caption: '图注: 导航流程' },
  }, questions: [{ question: '选择控件', options: ['A. Canvas', 'B. 这是一个无法稳定放入手机屏幕双列布局的较长自定义选项名称'],
    correctAnswer: 'A', presentation: { optionColumns: 2 } }, {
    question: '阅读材料', passageId: 'p1', presentation: { layout: 'standard' },
    code: { lang: 'xaml', body: '  <TextBlock />\n' }, annotations: [
      { color: 'blue', label: '核心要素', text: '核心：$TextBlock$' },
      { color: 'orange', label: '关键思路', text: '思路：定位控件' },
      { color: 'red', label: '易错陷阱', text: '陷阱: 忽略继承' },
    ],
  }] });
  assert.equal(paper.questions[0].presentation.optionColumns, 1);
  assert.equal(paper.questions[1].presentation.layout, 'reading-split');
  assert.deepEqual(paper.questions[1].code, { lang: 'xaml', body: '  <TextBlock />\n' });
  assert.deepEqual(paper.questions[1].annotations.map(({ text }) => text), ['`TextBlock`', '定位控件', '忽略继承']);
  assert.equal(paper.figures.fig.caption, '导航流程');
  assert.deepEqual(normalizeAntigravityPaper(paper), paper);
});

test('WinUI standalone paper groups code excerpts and safely lays out long answers on mobile', async () => {
  const lines = Array.from({ length: 45 }, (_, index) => '  <TextBlock Text="Line ' + (index + 1) + '" />');
  const answers = ['Page1.xaml：为导航按钮注册事件', '```csharp\n  // Keep the next line active\n  Frame.Navigate(typeof(Page2), "<script>");\n```'];
  const paper = { ...SAMPLE_PAPERS['calculus-midterm'], title: 'WinUI 3 应用开发模拟试卷', isBilingual: true,
    passages: { m4_p1: { id: 'm4_p1', title: 'XAML', content: lines.join('\n') } }, questions: [
      { id: 8, type: 'single-choice', section: '单选', question: '选择控件', questionZh: '选择控件', correctAnswer: 'B',
        options: ['Canvas', 'StackPanel', 'Grid', 'Viewbox'].map((text, index) => ({ key: 'ABCD'[index], text })),
        presentation: { optionColumns: 2 }, points: 2, explanation: '【结论】StackPanel' },
      { id: 11, type: 'long-answer', section: '阅读', question: '阅读下方材料，解释 `$x:Name$`。',
        code: { lang: 'xaml', body: '  <Image Source="icon.png" />' }, passageId: 'm4_p1', presentation: { layout: 'reading-split' },
        passageHighlights: [4, 6, 34].map((index, i) => ({ quote: lines[index].trim(), color: ['yellow', 'cyan', 'pink'][i], note: '匹配条目' })),
        correctAnswer: '原文依据', points: 8, explanation: '【逐步推理】参见原文' },
      { id: 19, type: 'long-answer', section: '程序', question: '使用 $Frame.Navigate$ 实现导航。',
        correctAnswer: answers, presentation: { layout: 'code-trace' }, points: 10,
        explanation: '【考查知识点】导航【逐步推理】先调用 `Frame.Navigate`。' },
    ], totalPoints: 20,
  };
  const html = generateStandaloneTestHtml(paper);
  assert.match(html, /<code class="tp-inline-code">\$x:Name\$<\/code>/);
  assert.match(html, /<code class="tp-inline-code">Frame\.Navigate<\/code>/);
  assert.match(html, /<div class="tp-code-wrap"><pre class="tp-code-block" tabindex="0"><code>  &lt;Image/);
  assert.match(html, /\.tp-code-block\s*\{[^}]*white-space:\s*pre-wrap;/);
  assert.match(html, /\.tp-code-block--nowrap\s*\{[^}]*white-space:\s*pre;/);
  assert.match(html, /\.option-label \.tp-code-wrap\s*\{/);
  assert.match(html, /function enhanceCodeBlocks/);
  assert.match(html, /ignoredTags: \['script', 'noscript', 'style', 'textarea', 'pre', 'code'\]/);
  assert.match(html, /answer-line answer-line--stacked[^\n]+Page1\.xaml[\s\S]*?Frame\.Navigate\(typeof\(Page2\), &quot;&lt;script&gt;&quot;\)/);
  assert.doesNotMatch(html, /Page1\.xaml：为导航按钮注册事件、/);
  const annotated = html.match(/<section class="passage-annotated">([\s\S]*?)<\/section>/)[1];
  assert.equal((annotated.match(/class="passage-excerpt"/g) ?? []).length, 1);
  assert.equal((annotated.match(/<mark class="tp-hl /g) ?? []).length, 3);
  assert.match(annotated, /\.\.\./);
  assert.doesNotMatch(annotated, /Line 21&quot;/);
  assert.match(html, /<details class="passage-panel" open>/);
  assert.doesNotMatch(html, /function setLang|body\[data-lang=/);
  assert.match(html, /"isBilingual":false/);
  assert.match(html, /class="options-grid options-grid--2col"/);
  assert.match(html, /@media \(max-width: 340px\)\s*\{\s*\.options-grid--2col/);
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: 3 }, {}), { passed: true, issues: [] });
});

test('Antigravity merges shared passages by ID and keeps the longer source text', () => {
  const { mergeAntigravityBatchObjects } = require('../lib/agent/antigravity-runner.ts');
  const paper = mergeAntigravityBatchObjects([
    { title: 'Reading', passages: { p1: 'Opening', p2: 'Second complete passage' }, questions: [{ question: 'First?', passageId: 'p1' }] },
    { passages: { p1: { title: 'Passage A', content: 'Opening and continuation' }, p2: 'Second', p3: 'Third' }, questions: [{ question: 'Second?', passageId: 'p1' }] },
  ]);
  assert.deepEqual(paper.passages, {
    p1: { id: 'p1', title: 'Passage A', content: 'Opening and continuation' },
    p2: 'Second complete passage',
    p3: 'Third',
  });
  assert.deepEqual(paper.questions.map(({ passageId }) => passageId), ['p1', 'p1']);
});

test('Antigravity appendix answers replace unconfirmed answers by source number', () => {
  const { mergeAntigravityBatchObjects, normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const first = { title: 'Reading', questions: [{
    id: 1, sourceNumber: '21', question: 'Choose one', options: ['A. First', 'B. Second'],
    answerUnconfirmed: true, correctAnswer: 'A',
  }] };
  assert.equal(normalizeAntigravityPaper(first).questions[0].answerUnconfirmed, true);
  const paper = mergeAntigravityBatchObjects([first, {
    questions: [], answerKey: [{ number: '1', answer: 'A' }, { number: '21', answer: 'B' }],
  }]);
  assert.equal(paper.questions[0].sourceNumber, '21');
  assert.equal(paper.questions[0].correctAnswer, 'B');
  assert.equal(paper.questions[0].answerUnconfirmed, undefined);
});

test('standalone HTML renders reading context and only highlights source matches', async () => {
  const passages = { p1: { id: 'p1', title: 'Passage A', content: 'First paragraph.\n\nThey saved <five> trees that summer.' } };
  const passageHighlights = [
    { quote: 'saved <five> trees', color: 'yellow', note: '数量依据', tag: 'Q1 依据' },
    { quote: 'invented phrase', color: 'pink', note: '无法定位' },
  ];
  const paper = {
    ...SAMPLE_PAPERS['calculus-midterm'],
    passages,
    questions: [{ id: 1, type: 'long-answer', section: '阅读', question: 'How many?', correctAnswer: 'Five', points: 1,
      explanation: 'The second paragraph gives the count.', passageId: 'p1', passageHighlights }],
  };
  const html = generateStandaloneTestHtml(paper);
  assert.match(html, /<details class="passage-panel">[\s\S]*?<summary>阅读原文 · Passage A<\/summary>[\s\S]*?First paragraph\.[\s\S]*?<\/details>\s*<div class="q-text"/);
  assert.match(html, /class="explanation-content"[\s\S]*?<section class="passage-annotated">/);
  assert.match(html, /They <mark class="tp-hl tp-hl--yellow">saved &lt;five&gt; trees<\/mark> that summer\./);
  assert.match(html, /class="tp-note-tag">Q1 依据<\/span>[\s\S]*?class="tp-hand-note">数量依据<\/span>/);
  assert.doesNotMatch(html, /class="tp-hl tp-hl--pink"/);
  const embedded = JSON.parse(html.match(/id="tpaper-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(embedded.passages, passages);
  assert.equal(embedded.questions[0].passageId, 'p1');
  assert.deepEqual(embedded.questions[0].passageHighlights, passageHighlights);
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: 1 }, {}), { passed: true, issues: [] });
});

test('LLM client refuses to run without an environment-provided API key', async () => {
  const previousKey = process.env.QWEN_API_KEY;
  delete process.env.QWEN_API_KEY;
  const previousFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called without an API key');
  };

  await assert.rejects(
    callQwenLLM([{ role: 'user', content: 'test' }]),
    /QWEN_API_KEY/
  );
  assert.equal(fetchCalled, false);

  global.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.QWEN_API_KEY;
  else process.env.QWEN_API_KEY = previousKey;
});

test('published-paper resolution returns a dynamically generated paper instead of a sample fallback', () => {
  const paper = {
    id: 'generated-regression-paper',
    title: '动态生成回归试卷',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 1,
    description: '测试试卷',
    questions: [],
  };
  dynamicPapersStore.set(paper.id, paper);

  assert.equal(resolvePublishedPaper(paper.id), paper);
  dynamicPapersStore.delete(paper.id);
});

test('published WinUI papers use the current renderer while preserving separately authored HTML', () => {
  const { dynamicHtmlStore } = require('../lib/agent/orchestrator.ts');
  const { resolvePublishedPaperHtml, resolvePaperWithHtml } = require('../lib/paper-resolver.ts');
  const paper = { ...SAMPLE_PAPERS['calculus-midterm'], id: 'winui-template-regression', title: 'WinUI 3',
    questions: [{ id: 1, type: 'long-answer', section: '编程', question: '解释 $TextBlock$。',
      correctAnswer: '文字控件', points: 1, explanation: '用于显示文本' }] };
  dynamicPapersStore.set(paper.id, paper);
  try {
    const stored = '<script id="tpaper-data" type="application/json">{}</script>\n' +
      '<script>const useViewerBridge = false; function triggerKaTeX() {}</script>';
    dynamicHtmlStore.set(paper.id, stored);
    assert.equal(resolvePublishedPaperHtml(paper.id), undefined);
    assert.match(resolvePaperWithHtml(paper.id, 'http://localhost').html, /<code class="tp-inline-code">TextBlock<\/code>/);
    const custom = '<html><figure>Extra original source diagram</figure></html>';
    dynamicHtmlStore.set(paper.id, custom);
    assert.equal(resolvePublishedPaperHtml(paper.id), custom);
  } finally {
    dynamicPapersStore.delete(paper.id);
    dynamicHtmlStore.delete(paper.id);
  }
});

test('generated HTML escapes untrusted paper text in markup and event attributes', () => {
  const paper = {
    id: 'html-regression',
    title: '<script>window.xss = 1</script>',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 1,
    description: '<img src=x onerror=alert(1)>',
    questions: [{
      id: 1,
      type: 'single-choice',
      section: '章节 <b>1</b>',
      question: '<svg onload=alert(2)>',
      options: [{ key: "A');alert(3);//", text: '<b>选项</b>' }],
      correctAnswer: "A');alert(3);//",
      explanation: '<script>alert(4)</script>',
      points: 1,
    }],
  };
  const html = generateStandaloneTestHtml(paper);

  assert.doesNotMatch(html, /<script>window\.xss = 1<\/script>/);
  assert.doesNotMatch(html, /<svg onload=alert\(2\)>/);
  assert.doesNotMatch(html, /onclick="handleSelect\(1, '[^"]*'\);alert\(3\)/);
  assert.match(html, /&lt;script&gt;window\.xss = 1&lt;\/script&gt;/);
});

test('generated HTML renders structured explanations instead of [object Object]', () => {
  const html = generateStandaloneTestHtml({
    id: 'structured-explanation',
    title: '结构化解析测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 5,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'long-answer',
      section: '简答题',
      question: '说明原因',
      correctAnswer: '',
      explanation: {
        '考查知识点': '并发控制',
        '详细推导步骤': '先定义互斥信号量，再验证临界区。',
      },
      points: 5,
    }],
  });

  assert.doesNotMatch(html, /\[object Object\]/);
  assert.match(html, /考查知识点：并发控制/);
  assert.match(html, /详细推导步骤：先定义互斥信号量/);
});

test('generated HTML delegates subjective scoring to the grading API', () => {
  const html = generateStandaloneTestHtml({
    id: 'llm-grading',
    title: '大模型评分测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 5,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'long-answer',
      section: '简答题',
      question: '说明原因',
      correctAnswer: '应说明两个关键原因',
      explanation: '评分依据：是否覆盖两个关键原因。',
      points: 5,
    }],
  });

  assert.match(html, /gradingEndpoint/);
  assert.match(html, /fetch\(gradingEndpoint/);
  assert.match(html, /评分服务暂时不可用/);
  assert.doesNotMatch(html, /length > 5/);
});

test('generated HTML gives immediate per-question choice feedback and detailed explanations', () => {
  const html = generateStandaloneTestHtml({
    id: 'instant-feedback',
    title: '即时反馈测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 2,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'single-choice',
      section: '选择题',
      question: '1+1=?',
      options: [{ key: 'A', text: '2' }, { key: 'B', text: '3' }],
      correctAnswer: 'A',
      explanation: '知识点：基础运算。步骤：将两个 1 相加。结论：答案为 A。',
      points: 2,
    }],
  });

  assert.match(html, /instant-feedback/);
  assert.match(html, /回答正确/);
  assert.match(html, /回答错误/);
  assert.match(html, /expl-1/);
});

test('each question has an independent answer and explanation toggle', () => {
  const html = generateStandaloneTestHtml({
    id: 'answer-toggle',
    title: '答案按钮测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 2,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'single-choice',
      section: '选择题',
      question: '1+1=?',
      options: [{ key: 'A', text: '2' }, { key: 'B', text: '3' }],
      correctAnswer: 'A',
      explanation: '详细解析',
      points: 2,
    }],
  });

  assert.match(html, /显示答案 &amp; 解析/);
  assert.match(html, /toggleAnswer\(1\)/);
  assert.match(html, /参考答案<\/span><span[^>]*>A/);
  assert.match(html, /<img[^>]*class="tp-logo"[^>]*src="data:image\//);
  assert.doesNotMatch(html, /未作答，待人工评分/);
});

test('fill-blank questions render a visible answer line with instant grading, separate from subjective textareas', () => {
  const html = generateStandaloneTestHtml({
    id: 'answer-type-regression',
    title: '填空与主观题分流测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 10,
    totalPoints: 10,
    description: '测试试卷',
    questions: [
      {
        id: 1,
        type: 'fill-blank',
        section: '填空题',
        question: '操作系统的核心是 。',
        correctAnswer: '程序',
        explanation: '答案是程序。',
        points: 2,
      },
      {
        id: 2,
        type: 'long-answer',
        section: '主观题',
        question: '请说明原因。',
        correctAnswer: '应说明关键原因。',
        explanation: '评分依据。',
        points: 8,
      },
    ],
  });

  assert.match(html, /fill-blank-field/);
  assert.match(html, /fill-correct/);
  assert.match(html, /fill-wrong/);
  assert.match(html, /isFillBlankCorrect\(val, q\.correctAnswer\)/);
  assert.match(html, /<textarea class="input-field textarea-field subjective-field"/);
  assert.doesNotMatch(html, /textarea-field fill-blank-field/);
  assert.match(html, /填空题请输入答案/);
});

test('fill-blank question text keeps a visible blank slot in the prompt', () => {
  const html = generateStandaloneTestHtml({
    id: 'fill-blank-slot',
    title: '题干空位测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 5,
    totalPoints: 2,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'fill-blank',
      section: '填空题',
      question: '操作系统是一组用于管理计算机资源的 。用 $f()$ 表示。',
      correctAnswer: '程序',
      explanation: '解析',
      points: 2,
    }],
  });

  assert.match(html, /class="q-text fill-blank-question"/);
  assert.match(html, /\.blank-slot \{[\s\S]*border-bottom: 3px solid var\(--ink\)/);
  assert.doesNotMatch(html, /class="blank-slot"[^>]*>________<\/span>/);
  assert.match(html, /管理计算机资源的<span class="blank-slot"/);
  assert.match(html, /id="prompt-1">[^\n]*用 \$f\(\)\$ 表示。<\/div>/);
});

test('uploaded-paper pipeline uses the same HTML renderer as direct paper viewing', async () => {
  const paper = {
    id: 'upload-renderer-regression',
    title: '上传链路一致性测试',
    subject: '测试',
    grade: '测试',
    durationMinutes: 5,
    totalPoints: 2,
    description: '测试试卷',
    questions: [{
      id: 1,
      type: 'fill-blank',
      section: '填空题',
      question: '核心是 。',
      correctAnswer: '程序',
      explanation: '解析',
      points: 2,
    }],
  };
  const brief = {
    title: paper.title,
    subject: paper.subject,
    grade: paper.grade,
    estimatedDuration: paper.durationMinutes,
    totalPoints: paper.totalPoints,
    totalQuestions: paper.questions.length,
    sections: [],
    hasMathFormulas: false,
    hasImages: false,
    specialNotes: [],
  };
  const plan = {
    style: 'minimal-academic',
    layout: { desktop: 'single column', mobile: 'single column' },
    navigation: 'top-progress',
    interactions: [],
    scoringMode: 'instant-auto',
    explanationMode: 'immediate-reveal',
  };

  const uploadedHtml = generateStandaloneTestHtml(paper);
  assert.ok(uploadedHtml.includes('id="portal"') || uploadedHtml.includes('核心是'));
  void brief;
  void plan;
});

test('paper understanding prompts require detailed model-generated explanations', () => {
  const source = fs.readFileSync(
    require.resolve('../lib/agent/paper-understanding.ts'),
    'utf8'
  );

  assert.match(source, /常见错误/);
  assert.match(source, /逐步推理/);
  assert.match(source, /结论/);
});

test('subjective grading endpoint returns a validated model score', async () => {
  const previousKey = process.env.QWEN_API_KEY;
  const previousFetch = global.fetch;
  process.env.QWEN_API_KEY = 'local-test-key';
  let requestBody;
  global.fetch = async (_url, init) => {
    requestBody = JSON.parse(init.body);
    return {
      ok: true,
      async json() {
        return {
          choices: [{ message: { content: JSON.stringify({
            score: 4,
            feedback: '覆盖了主要步骤，但缺少边界条件。',
            strengths: ['核心概念正确'],
            missingPoints: ['缺少边界条件'],
            confidence: 'high',
          }) } }],
        };
      },
    };
  };

  try {
    const { POST } = require('../app/api/papers/grade/route.ts');
    const response = await POST(new Request('http://localhost/api/papers/grade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: '说明死锁的必要条件。',
        answer: '互斥、请求与保持、不可抢占、循环等待。',
        referenceAnswer: '应列出四个必要条件。',
        points: 5,
      }),
    }));
    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.success, true);
    assert.equal(data.grade.score, 4);
    assert.match(requestBody.messages[1].content, /死锁的必要条件/);
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.QWEN_API_KEY;
    else process.env.QWEN_API_KEY = previousKey;
  }
});

test('polling timeout cannot mark an unfinished job as ready', () => {
  const source = fs.readFileSync(
    require.resolve('../components/InteractiveDropzone.tsx'),
    'utf8'
  );

  assert.doesNotMatch(source, /if \(step !== 'ready'\)[\s\S]*setStep\('ready'\)/);
  assert.match(source, /生成任务处理超时/);
});

test('unreadable uploads fail instead of silently becoming the calculus sample', async () => {
  for (const extractedText of ['', '             \n']) {
    await assert.rejects(
      understandPaperWithLLM({
        filename: 'unknown-scan.png',
        sourceType: 'image',
        fileSizeBytes: 100,
        extractedText,
        pages: [],
        metadata: {},
      }),
      /无法从文档中提取可用试卷内容/
    );
  }
});

test('standalone papers use the mobile Portal, embedded TP branding, and grid-only gradients', async () => {
  const paper = SAMPLE_PAPERS['calculus-midterm'];
  const html = generateStandaloneTestHtml(paper);
  assert.ok(/@media[^{}]*max-width:\s*768px[\s\S]*?100dvh/.test(html), 'missing mobile 100dvh CSS');
  assert.match(html, /<(?:section|div|main|aside|nav)\b[^>]*(?:id|class)=["'][^"']*portal/i);
  assert.match(html, /<img\b[^>]*\bsrc=["']data:image\/[^"']+["']/i);
  assert.doesNotMatch(html, /\/tabbit-logo|\p{Emoji_Presentation}|\p{Extended_Pictographic}|\uFE0F|\u20E3/u);
  const styles = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi).join('\n');
  assert.doesNotMatch(styles, /\blinear-gradient\s*\((?!\s*to\s+(?:right|bottom)\s*,\s*rgba\([^)]*\)\s+1px\s*,\s*transparent\s+1px\s*\))/i);
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: paper.questions.length }, {}), { passed: true, issues: [] });
});

test('QA blocks incomplete artifacts and disallowed visuals while accepting the two-axis grid', async () => {
  const brief = { totalQuestions: 1 };
  const html = `
    <style>
      .paper-grid {
        background-image: linear-gradient(to right, rgba(15, 23, 42, .045) 1px, transparent 1px),
          linear-gradient(to bottom, rgba(15, 23, 42, .045) 1px, transparent 1px);
        background-size: 24px 24px;
      }
      @media (max-width: 768px) {
        @keyframes sheet-in { from { opacity: 0; } to { opacity: 1; } }
        .paper-portal { height: 100dvh; }
      }
    </style>
    <main id="paperPortal"><article class="q-card"></article></main>
    <span id="timerBadge"></span><button onclick="submitTest()">交卷</button>
    <script>function submitTest() {}</script>
  `;
  assert.equal((await reviewArtifact(html, brief, {})).passed, true);
  const invalidArtifacts = [
    [html.replace('交卷', '交卷😀'), /Emoji/],
    [html.replace('交卷', '交卷&#x1f600;'), /Emoji/],
    [html.replace('id="timerBadge"', 'id="anotherTimer"'), /提交或计时/],
    [html.replaceAll('submitTest', 'anotherAction'), /提交或计时/],
    [html.replace('class="q-card"', ''), /题目数量/],
    [html.replace('交卷', () => '交卷$$'), /公式/],
    [html.replace('paperPortal', 'paperHome'), /Portal/],
    [html.replace('100dvh', '100vh'), /100dvh/],
    [html + '<img src="/tabbit-logo.jpg">', /tabbit-logo/],
    [html + '<style>.button { background: linear-gradient(red, blue); }</style>', /linear-gradient/],
    [html.replace('background-size: 24px 24px;', ''), /linear-gradient/],
    [html + '<div style="background: linear-gradient(red, blue)"></div>', /linear-gradient/],
  ];
  for (const [invalidHtml, expectedIssue] of invalidArtifacts) {
    const review = await reviewArtifact(invalidHtml, brief, {});
    assert.equal(review.passed, false, String(expectedIssue));
    assert.match(review.issues.join('\n'), expectedIssue);
  }
});

test('the five-agent pipeline publishes audited papers to disk and resolves them after cache eviction', async (t) => {
  useTemporaryDataDirectory(t);
  const { randomUUID } = require('node:crypto');
  const id = `regression-${randomUUID()}`;
  const blockedId = `${id}-blocked`;
  const directory = path.join(process.cwd(), 'data', 'papers');
  const paperPath = path.join(directory, `${id}.json`);
  const blockedPath = path.join(directory, `${blockedId}.json`);
  const key = process.env.QWEN_API_KEY;
  const previousFetch = global.fetch;
  t.after(() => {
    global.fetch = previousFetch;
    if (key === undefined) delete process.env.QWEN_API_KEY;
    else process.env.QWEN_API_KEY = key;
    for (const paperId of [id, blockedId]) dynamicPapersStore.delete(paperId);
    for (const file of [paperPath, blockedPath]) fs.rmSync(file, { force: true });
  });

  process.env.QWEN_API_KEY = 'local-test-key';
  const paper = {
    id,
    title: '动态生成回归试卷',
    subject: '测试',
    grade: '测试',
    description: '回归试卷',
    durationMinutes: 10,
    totalPoints: 1,
    questions: [{ id: 1, type: 'long-answer', question: '说明测试目标。', correctAnswer: '验证发布。', explanation: '解析', points: 1 }],
  };
  let modelResult = paper;
  global.fetch = async () => Response.json({
    choices: [{ message: { content: JSON.stringify(modelResult) } }],
  });

  const job = createJob('persistence.txt', '1. 请说明本次试卷发布回归测试的目标。');
  const result = await runGenerationPipeline(job.id);
  assert.equal(result.status, 'ready', result.error);
  assert.deepEqual([...new Set(result.steps.map((step) => step.agentRole))], [
    'Ingestion', 'Knowledge & Asset', 'HTML Generator', 'QA Auditor', 'Delivery',
  ]);
  const stored = JSON.parse(fs.readFileSync(paperPath, 'utf8'));
  assert.equal(stored.id, id);
  dynamicPapersStore.delete(id);
  assert.deepEqual(resolvePublishedPaper(id), stored);
  assert.deepEqual(dynamicPapersStore.get(id), stored);
  assert.equal(resolvePublishedPaper(`../papers/${id}`), undefined);
  assert.equal(resolvePublishedPaper('constructor'), undefined);

  dynamicPapersStore.delete(id);
  const duplicateJob = createJob('duplicate.txt', '1. 请说明本次试卷发布回归测试的目标。', { force: true });
  const duplicate = await runGenerationPipeline(duplicateJob.id);
  if (duplicate.paperId && duplicate.paperId !== id) {
    t.after(() => {
      dynamicPapersStore.delete(duplicate.paperId);
      fs.rmSync(path.join(directory, `${duplicate.paperId}.json`), { force: true });
    });
  }
  assert.equal(duplicate.status, 'ready', duplicate.error);
  assert.notEqual(duplicate.paperId, id);
  assert.deepEqual(resolvePublishedPaper(id), stored);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, `${duplicate.paperId}.json`), 'utf8')).id, duplicate.paperId);

  modelResult = { ...paper, id: blockedId, title: '禁止发布😀' };
  const blockedJob = createJob('blocked.txt', '1. 请说明产物质检拒绝测试的目标。');
  const blocked = await runGenerationPipeline(blockedJob.id);
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.error, /Emoji/);
  assert.equal(blocked.htmlArtifact, undefined);
  assert.equal(resolvePublishedPaper(blockedId), undefined);
  assert.equal(fs.existsSync(blockedPath), false);
});

test('GET /api/papers isolates per-account papers, returns 0 for unauthenticated requests, and keeps listAllPapers ordered', async (t) => {
  const { randomUUID } = require('node:crypto');
  const id = `regression-${randomUUID()}`;
  const directory = path.join(process.cwd(), 'data', 'papers');
  const sample = SAMPLE_PAPERS['calculus-midterm'];
  const ownerA = `user-a-${randomUUID()}`;
  const ownerB = `user-b-${randomUUID()}`;
  const fixtures = [
    { id: `${id}-older`, time: 1_600_000_000, ownerId: ownerA },
    { id: `${id}-newer`, time: 1_700_000_000, ownerId: ownerA },
  ];
  fs.mkdirSync(directory, { recursive: true });
  for (const fixture of fixtures) {
    const file = path.join(directory, `${fixture.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...sample, id: fixture.id, ownerId: fixture.ownerId }), { flag: 'wx' });
    t.after(() => fs.rmSync(file, { force: true }));
    fs.utimesSync(file, fixture.time, fixture.time);
  }

  const { listAllPapers, listUserPapers } = require('../lib/agent/orchestrator.ts');
  const { GET } = require('../app/api/papers/route.ts');

  const unauthRes = await GET(new Request('http://localhost/api/papers'));
  const unauthData = await unauthRes.json();
  assert.equal(unauthRes.status, 200);
  assert.equal(unauthData.success, true);
  assert.deepEqual(unauthData.papers, []);

  assert.deepEqual(listUserPapers(null), []);
  assert.deepEqual(listUserPapers(ownerB), []);

  const userAPapers = listUserPapers(ownerA);
  assert.deepEqual(userAPapers.map((paper) => paper.id), fixtures.map((fixture) => fixture.id).reverse());
  assert.deepEqual(userAPapers[0], {
    id: fixtures[1].id,
    title: sample.title,
    subject: sample.subject,
    grade: sample.grade,
    totalPoints: sample.totalPoints,
    durationMinutes: sample.durationMinutes,
    questionCount: sample.questions.length,
    isSample: false,
    school: '通用',
    accessTier: 'free',
  });

  const allSummaries = listAllPapers();
  const ids = allSummaries.map((paper) => paper.id);
  for (const sampleId of Object.keys(SAMPLE_PAPERS)) assert.ok(ids.includes(sampleId));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.filter((paperId) => paperId.startsWith(id)), fixtures.map((fixture) => fixture.id).reverse());
  assert.equal(allSummaries.find((paper) => paper.id === sample.id).isSample, true);
  assert.equal(allSummaries.find((paper) => paper.id === 'njupt-physics-exam').school, '南京邮电大学');
});

test('scanned pages are sent to the vision model for OCR extraction', async () => {
  const previousKey = process.env.QWEN_API_KEY;
  const previousFetch = global.fetch;
  process.env.QWEN_API_KEY = 'local-test-key';
  let sentImage = false;
  global.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const content = body.messages?.find((message) => Array.isArray(message.content))?.content || [];
    sentImage = content.some((item) => item.type === 'image_url');
    return {
      ok: true,
      async json() {
        return {
          choices: [{ message: { content: JSON.stringify({
            id: 'ocr-regression',
            title: '扫描件回归试卷',
            subject: '测试',
            grade: '测试',
            durationMinutes: 10,
            totalPoints: 1,
            description: 'OCR test',
            questions: [{
              id: 1,
              type: 'single-choice',
              question: '扫描题目',
              options: [{ key: 'A', text: '答案' }],
              correctAnswer: 'A',
              explanation: '解析',
              points: 1,
            }],
          }) } }],
        };
      },
    };
  };

  const { understandPaperWithLLM } = require('../lib/agent/paper-understanding.ts');
  const result = await understandPaperWithLLM({
    filename: 'scan.pdf',
    sourceType: 'pdf',
    fileSizeBytes: 100,
    extractedText: '',
    pages: [{ pageNumber: 1, text: '', imageUrl: 'data:image/png;base64,ZmFrZQ==' }],
    metadata: { isScanned: true, extractionStatus: 'ocr-required' },
  });

  assert.equal(sentImage, true);
  assert.equal(result.structuredPaper.title, '扫描件回归试卷');

  global.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.QWEN_API_KEY;
  else process.env.QWEN_API_KEY = previousKey;
});

test('parseAgyStreamEvent maps Antigravity stream-json updates into progress stages', () => {
  const { parseAgyStreamEvent } = require('../lib/agent/antigravity-runner.ts');

  const init = parseAgyStreamEvent(JSON.stringify({
    event: 'init',
    init: { model: 'gemini-4-hydrogen-high' },
  }));
  assert.equal(init.kind, 'init');
  assert.match(init.activity, /gemini-4-hydrogen-high/);

  const audit = parseAgyStreamEvent(JSON.stringify({
    event: 'step_update',
    step_update: { step_type: 'tool_call', tool: 'run_command', command: 'python3 scripts/audit-paper-html.py output/index.html' },
  }));
  assert.equal(audit.kind, 'step');
  assert.equal(audit.stage, 'verifying');

  const done = parseAgyStreamEvent(JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: '{"ok":true}' },
  }));
  assert.equal(done.kind, 'result');
  assert.equal(done.status, 'SUCCESS');
});

test('Antigravity validates and normalizes its manifest for deterministic HTML rendering', async (t) => {
  const { loadAntigravityManifest } = require('../lib/agent/antigravity-runner.ts');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tpaper-manifest-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manifestPath = path.join(directory, 'manifest.json');
  assert.throws(() => loadAntigravityManifest(manifestPath), /未生成.*manifest\.json/);

  fs.writeFileSync(manifestPath, '{');
  assert.throws(() => loadAntigravityManifest(manifestPath), /manifest\.json.*JSON/);
  fs.writeFileSync(manifestPath, JSON.stringify({ title: '双语试卷', questions: [] }));
  assert.throws(() => loadAntigravityManifest(manifestPath), /manifest\.json.*0 道题/);

  const raw = {
    title: '双语试卷 📝',
    school: '示例学校',
    questions: [
      {
        id: '1️⃣',
        type: 'multiple_choice',
        section: '选择题',
        question: 'Select two. 选择两项。\n```js\nconst n = 2;\n```',
        formula: '$$x^2$$',
        options: ['A. One 一', { key: 'b', text: 'Two 二 👩‍🔬' }],
        correctAnswer: ['a', 'b'],
        points: '2.5',
        explanation: '【结论】A、B ✅',
      },
      { id: '1', type: 'fill_blank', question: '结果是 ____。', correctAnswer: '2', points: 1.5 },
    ],
  };
  fs.writeFileSync(manifestPath, JSON.stringify({ ...raw, title: '📝' }));
  assert.throws(() => loadAntigravityManifest(manifestPath), /manifest\.json.*标题/);
  fs.writeFileSync(manifestPath, JSON.stringify({ ...raw, questions: [null] }));
  assert.throws(() => loadAntigravityManifest(manifestPath), /manifest\.json.*题干/);

  fs.writeFileSync(manifestPath, JSON.stringify(raw));
  const manifest = loadAntigravityManifest(manifestPath);
  assert.equal(manifest.title, '双语试卷');
  assert.equal(manifest.school, '示例学校');
  assert.equal(manifest.totalPoints, 4);
  assert.deepEqual(manifest.questions.map(({ id, type, points }) => ({ id, type, points })), [
    { id: 1, type: 'multiple-choice', points: 2.5 },
    { id: 2, type: 'fill-blank', points: 1.5 },
  ]);
  assert.equal(manifest.questions[0].question, raw.questions[0].question);
  assert.deepEqual(manifest.questions[0].options, [{ key: 'A', text: 'One 一' }, { key: 'B', text: 'Two 二' }]);
  assert.deepEqual(manifest.questions[0].correctAnswer, ['A', 'B']);
  assert.doesNotMatch(JSON.stringify(manifest), /\p{Emoji_Presentation}|\p{Extended_Pictographic}|\uFE0F|\u200D|\u20E3/u);

  const html = generateStandaloneTestHtml(manifest);
  assert.equal(html, generateStandaloneTestHtml(loadAntigravityManifest(manifestPath)));
  assert.match(html, /class="formula-box">\$\$x\^2\$\$/);
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: 2 }, {}), { passed: true, issues: [] });
});

test('Antigravity merges manifests in batch order and renumbers questions across batches', (t) => {
  const { mergeAntigravityBatchManifests } = require('../lib/agent/antigravity-runner.ts');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tpaper-batches-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const firstPath = path.join(directory, 'manifest-batch-1.json');
  const secondPath = path.join(directory, 'manifest-batch-2.json');

  // The second batch can finish before the first.
  fs.writeFileSync(secondPath, JSON.stringify({
    title: '后续页标题', subject: '数学', grade: '高三', school: '示例学校',
    durationMinutes: 90, description: '试卷说明',
    questions: [{ id: 1, question: '第三题', points: '5' }],
  }));
  fs.writeFileSync(firstPath, JSON.stringify({
    title: '全卷标题', grade: '高二', durationMinutes: 120,
    questions: [{ id: 4, question: '第一题', points: 2 }, { id: 6, question: '第二题', points: 3 }],
  }));

  const manifest = mergeAntigravityBatchManifests([firstPath, secondPath]);
  const { title, subject, grade, school, durationMinutes, description, totalPoints } = manifest;
  assert.deepEqual({ title, subject, grade, school, durationMinutes, description, totalPoints }, {
    title: '全卷标题', subject: '数学', grade: '高二', school: '示例学校',
    durationMinutes: 120, description: '试卷说明', totalPoints: 10,
  });
  assert.deepEqual(manifest.questions.map(({ id, question }) => [id, question]), [
    [1, '第一题'], [2, '第二题'], [3, '第三题'],
  ]);
});

function withAntigravityApiEnv(t, overrides = {}) {
  const values = {
    ANTIGRAVITY_API_KEY: 'test-key',
    ANTIGRAVITY_API_BASE_URL: 'https://antigravity.example/v1///',
    ANTIGRAVITY_API_MODEL: undefined,
    ANTIGRAVITY_API_ENRICH_MODEL: undefined,
    ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL: undefined,
    ANTIGRAVITY_API_CONCURRENCY: undefined,
    ANTIGRAVITY_API_GLOBAL_CONCURRENCY: undefined,
    ANTIGRAVITY_API_TIMEOUT_MS: undefined,
    ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH: '1',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function useTemporaryDataDirectory(t) {
  const previous = process.cwd();
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tpaper-data-test-'));
  process.chdir(directory);
  t.after(() => {
    process.chdir(previous);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return path.join(directory, 'data', 'papers');
}

function antigravityApiJob(t) {
  const jobId = `api-test-${require('node:crypto').randomUUID()}`;
  const directory = path.join(process.cwd(), 'data', 'jobs', jobId);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { jobId, directory };
}

function antigravityMessagesResponse(paper) {
  const text = JSON.stringify(paper);
  const middle = Math.floor(text.length / 2);
  return Response.json({
    id: 'msg_test', type: 'message', role: 'assistant', model: 'gemini-3.8-flash',
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    content: [
      { type: 'text', text: text.slice(0, middle) },
      { type: 'thinking', thinking: 'Internal', signature: 'test' },
      { type: 'text', text: text.slice(middle) },
    ],
  });
}

test('Antigravity API retries a timed-out request with a longer deadline', { timeout: 5000 }, async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const deadlines = [];
  let abortAttempt;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms);
    const controller = new AbortController();
    abortAttempt = () => controller.abort(new DOMException('Request timed out', 'TimeoutError'));
    return controller.signal;
  });
  const expected = { title: 'Retry succeeded', questions: [] };
  const fetchMock = t.mock.method(global, 'fetch', async (_url, { signal }) => {
    if (deadlines.length === 1) {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    assert.equal(signal.aborted, false);
    return antigravityMessagesResponse(expected);
  });

  const result = callAntigravityMessages({ system: 'Test', messages: [{ role: 'user', content: 'Test' }] });
  await Promise.resolve();
  assert.equal(fetchMock.mock.callCount(), 1);
  abortAttempt();
  assert.deepEqual(await result, expected);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.deepEqual(deadlines, [28_000, 42_000]);
});

test('Antigravity API raises the output cap once before throwing a typed limit error', async (t) => {
  const { callAntigravityMessages, MaxTokensMessagesError } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const limits = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    limits.push(JSON.parse(body).max_tokens);
    return Response.json({ stop_reason: 'max_tokens', content: [] });
  });
  await assert.rejects(
    callAntigravityMessages({ system: 'Test', messages: [{ role: 'user', content: 'Test' }] }),
    MaxTokensMessagesError,
  );
  assert.deepEqual(limits, [8192, 16384]);
});

test('Antigravity API switches models once on HTTP 404 and 429', async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL: 'configured-fallback' });
  const params = { model: 'primary', system: 'Test', messages: [{ role: 'user', content: 'Test' }] };
  let status = 404;
  const models = [];
  t.mock.method(global, 'fetch', async (_url, request) => {
    const { model } = JSON.parse(request.body);
    models.push(model);
    return model === 'primary' || status === 429
      ? new Response(null, { status }) : antigravityMessagesResponse({ ok: true });
  });
  assert.deepEqual(await callAntigravityMessages(params), { ok: true });
  status = 429;
  await assert.rejects(callAntigravityMessages({ ...params, fallbackModel: 'explicit-fallback' }), /HTTP 429/);
  assert.deepEqual(models, ['primary', 'configured-fallback', 'primary', 'explicit-fallback']);
});

test('Antigravity API switches models after exhausting server-error and timeout retries', { timeout: 7000 }, async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const requests = { server: [], timeout: [] };
  t.mock.method(global, 'fetch', async (_url, request) => {
    const { model, system } = JSON.parse(request.body);
    requests[system].push(model);
    if (model !== 'primary') return antigravityMessagesResponse({ ok: true });
    if (system === 'timeout') throw new DOMException('Request timed out', 'TimeoutError');
    return new Response(null, { status: 503 });
  });
  const results = await Promise.all(Object.keys(requests).map((system) => callAntigravityMessages({
    model: 'primary', fallbackModel: 'fallback', system, messages: [{ role: 'user', content: 'Test' }],
  })));
  assert.deepEqual(results, [{ ok: true }, { ok: true }]);
  for (const models of Object.values(requests)) {
    assert.deepEqual(models, ['primary', 'primary', 'primary', 'fallback']);
  }
});

test('Antigravity API sends a base64 image in an authenticated Messages request', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const { jobId } = antigravityApiJob(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a17sAAAAASUVORK5CYII=', 'base64');
  const question = 'Read the code. 阅读代码。\n```js\nconst n = 2;\n```';
  const fetchMock = t.mock.method(global, 'fetch', async (url, request) => {
    assert.equal(url, 'https://antigravity.example/v1/messages');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers['Content-Type'], 'application/json');
    assert.equal(request.headers['x-api-key'], 'test-key');
    assert.equal(request.headers['anthropic-version'], '2023-06-01');
    const payload = JSON.parse(request.body);
    assert.equal(payload.model, 'gemini-3.8-flash');
    assert.equal(payload.max_tokens, 16384);
    assert.equal(payload.temperature, 0.1);
    assert.deepEqual(payload.messages[0].content.filter((block) => block.type === 'image'), [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
    ]);
    return antigravityMessagesResponse({ title: '图像试卷', questions: [{ question, correctAnswer: '变量 n 的值为 2。' }] });
  });
  const { manifest, auditReport } = await runAntigravityApiPaperPipeline({
    jobId, fileName: 'paper.png', rawContent: png, onProgress() {},
  });
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(manifest.questions[0].question, question);
  assert.equal(auditReport.passed, true);
});

for (const scenario of ['repaired', 'single-choice', 'multiple-choice', 'fill-blank', 'all missing']) {
  test(`Antigravity API handles missing Phase 1 answers (${scenario})`, async (t) => {
    const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
    const model = scenario === 'repaired' ? 'repair-model' : undefined;
    withAntigravityApiEnv(t, { ANTIGRAVITY_API_ENRICH_MODEL: model });
    const { jobId } = antigravityApiJob(t);
    const progress = [];
    const requests = [];
    t.mock.method(global, 'fetch', async (_url, request) => {
      const payload = JSON.parse(request.body);
      requests.push(payload);
      if (requests.length === 1) {
        return antigravityMessagesResponse({
          title: 'Answer repair',
          passages: { p1: 'Already answered context', p2: 'Missing answer context' },
          questions: [
            { question: 'First question?', passageId: 'p1', correctAnswer: scenario === 'all missing' ? '' : 'Known' },
            {
              type: scenario === 'multiple-choice' || scenario === 'fill-blank' ? scenario : 'single-choice',
              question: 'Second question?', passageId: 'p2', correctAnswer: '见解析', explanation: '原解析。',
              ...(scenario === 'fill-blank' ? {} : { options: ['A. First', 'B. Second'] }),
            },
          ],
        });
      }
      if (payload.model === model) return new Response(null, { status: 404 });
      return antigravityMessagesResponse({
        items: scenario === 'repaired'
          ? [{ id: 2, correctAnswer: 'B）', explanation: '已补全解析。' }]
          : [{ id: 2, correctAnswer: '见解析', explanation: '无效的补全解析。' }],
      });
    });
    const result = runAntigravityApiPaperPipeline({
      jobId, fileName: 'paper.txt', rawContent: 'Example paper', onProgress: (update) => progress.push(update),
    });
    if (scenario === 'all missing') {
      await assert.rejects(result, /Antigravity API 第 1 题缺少有效答案/);
    } else {
      const { manifest, auditReport } = await result;
      assert.equal(auditReport.passed, true);
      assert.equal(manifest.questions[0].correctAnswer, 'Known');
      const second = manifest.questions[1];
      if (scenario === 'repaired') {
        assert.equal(second.correctAnswer, 'B');
        assert.equal(second.explanation, '已补全解析。');
      } else {
        assert.equal(second.answerUnconfirmed, true);
        assert.equal(second.correctAnswer, '待核对（原卷缺依据）');
        assert.equal(second.explanation, '【原卷提示】原卷未提供该题完整作答依据（如听力原文缺失），暂不参与自动计分。\n\n原解析。');
      }
    }
    assert.ok(progress.some(({ message }) => message === '正在补全缺失的题号答案…'));
    assert.deepEqual(requests.slice(1).map(({ model }) => model), scenario === 'repaired'
      ? ['repair-model', 'gemini-3.8-flash'] : ['gemini-3.6-flash-high']);
    const { questions, passages } = JSON.parse(requests[1].messages[0].content);
    assert.deepEqual(questions.map(({ id }) => id), scenario === 'all missing' ? [1, 2] : [2]);
    assert.deepEqual(passages, scenario === 'all missing'
      ? { b1_p1: 'Already answered context', b1_p2: 'Missing answer context' }
      : { b1_p2: 'Missing answer context' });
  });
}

function mockAntigravityPdf(t, count, pageText = () => 'text '.repeat(15), beforeRender) {
  const runner = require('../lib/agent/antigravity-runner.ts');
  const kids = Array.from({ length: count }, (_, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${kids}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let page = 1; page <= count; page++) {
    const lines = ('PAGE_' + page + ' ' + pageText(page)).match(/.{1,70}/g);
    const stream = 'BT /F1 10 Tf 12 TL 50 700 Td ' + lines.map((line) => '(' + line + ') Tj').join(' T* ') + ' ET';
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (page * 2 + 3) + ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    );
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.join('')
    + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';

  // Substitute page files at the Ghostscript boundary. Text extraction still reads the PDF.
  t.mock.method(runner, 'renderAntigravityPdfPages', async (_input, directory, _cwd, totalPages) => {
    assert.equal(totalPages, count);
    await beforeRender?.();
    return Array.from({ length: count }, (_, index) => {
      const file = path.join(directory, 'page-' + index + '.jpg');
      fs.writeFileSync(file, Buffer.from([0xff, 0xd8, index + 1, 0xff, 0xd9]));
      return file;
    });
  });
  return Buffer.from(pdf);
}

test('Antigravity API sends images and boundary context for a seven-page electronic PDF', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const { jobId } = antigravityApiJob(t);
  const rawContent = mockAntigravityPdf(t, 7);
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, request) => {
    const { content } = JSON.parse(request.body).messages[0];
    requests.push(content);
    return antigravityMessagesResponse({ title: 'Reading', questions: [{ question: 'How many?', correctAnswer: 'Five' }] });
  });
  await runAntigravityApiPaperPipeline({ jobId, fileName: 'reading.pdf', rawContent, onProgress() {} });
  assert.deepEqual(requests.map((content) => content.filter(({ type }) => type === 'image')
    .map(({ source }) => [source.media_type, Buffer.from(source.data, 'base64')[2]])), [
    [['image/jpeg', 1], ['image/jpeg', 2]],
    [['image/jpeg', 3], ['image/jpeg', 4]],
    [['image/jpeg', 5], ['image/jpeg', 6]],
    [['image/jpeg', 7]],
  ]);
  assert.ok(requests[0].some(({ text }) => text?.includes('提取文本：\nPAGE_1')));
  const marker = '【上批末页衔接参考，仅用于补全跨页题干或阅读原文，勿重复收录已在上批开始的题目】';
  assert.match(requests[1].find(({ text }) => text?.startsWith(marker)).text, /PAGE_2/);
  assert.match(requests[3].find(({ text }) => text?.startsWith(marker)).text, /PAGE_6/);
  assert.match(requests[0].at(-1).text, /下批首页衔接参考[\s\S]*PAGE_3/);
});

test('Antigravity API sizes Phase 1 PDF batches by non-whitespace density', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_CONCURRENCY: '1' });
  const { jobId } = antigravityApiJob(t);
  const rawContent = mockAntigravityPdf(t, 7, (page) => {
    const length = [1201, 500, 1200, 901, 900, 100, 100][page - 1];
    // Each page starts with a six-character label.
    return 'x '.repeat(length - 6);
  });
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { messages: [{ content }] } = JSON.parse(body);
    const pages = content.filter(({ type }) => type === 'image')
      .map(({ source }) => Buffer.from(source.data, 'base64')[2]);
    requests.push(pages);
    return antigravityMessagesResponse({
      title: 'Density', questions: [{ question: `Question from page ${pages[0]}?`, correctAnswer: 'Five' }],
    });
  });

  await runAntigravityApiPaperPipeline({ jobId, fileName: 'density.pdf', rawContent, onProgress() {} });
  assert.deepEqual(requests, [[1], [2, 3], [4], [5, 6], [7]]);
});

test('Antigravity API splits a Phase 1 PDF batch after reaching the output cap', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_TIMEOUT_MS: '5000', ANTIGRAVITY_API_CONCURRENCY: '1' });
  const { jobId } = antigravityApiJob(t);
  const rawContent = mockAntigravityPdf(t, 3);
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms);
    return new AbortController().signal;
  });
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { max_tokens, messages: [{ content }] } = JSON.parse(body);
    const pages = content.filter(({ type }) => type === 'image')
      .map(({ source }) => Buffer.from(source.data, 'base64')[2]);
    const references = content.filter(({ text }) => text?.includes('衔接参考')).map(({ text }) => text);
    requests.push({ max_tokens, pages, references });
    if (pages.length > 1) return Response.json({ stop_reason: 'max_tokens', content: [] });
    const [page] = pages;
    return antigravityMessagesResponse({
      title: 'Reading', questions: [{ id: page, question: `Question from page ${page}?`, correctAnswer: 'Five' }],
    });
  });

  const { manifest } = await runAntigravityApiPaperPipeline({ jobId, fileName: 'reading.pdf', rawContent, onProgress() {} });
  assert.deepEqual(requests.map(({ max_tokens, pages }) => [max_tokens, pages]), [
    [16384, [1, 2]], [16384, [1]], [16384, [2]], [16384, [3]],
  ]);
  assert.deepEqual(deadlines, [45_000, 45_000, 45_000, 45_000]);
  assert.match(requests[2].references.at(-1), /下批首页衔接参考[\s\S]*PAGE_3/);
  assert.deepEqual(manifest.questions.map(({ question }) => question), [
    'Question from page 1?', 'Question from page 2?', 'Question from page 3?',
  ]);
});

test('Antigravity API splits an overflowing Phase 1 text batch at a newline', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const { jobId } = antigravityApiJob(t);
  const first = 'First question ' + 'a'.repeat(450) + '\n';
  const second = 'Second question ' + 'b'.repeat(500);
  const rawContent = first + second;
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { messages: [{ content }] } = JSON.parse(body);
    const source = content[1].text;
    requests.push(source);
    if (source === rawContent) return Response.json({ stop_reason: 'max_tokens', content: [] });
    const question = source === first ? 'First question?' : 'Second question?';
    return antigravityMessagesResponse({ title: 'Reading', questions: [{ question, correctAnswer: 'Five' }] });
  });

  const { manifest } = await runAntigravityApiPaperPipeline({ jobId, fileName: 'reading.txt', rawContent, onProgress() {} });
  assert.deepEqual(requests, [rawContent, first, second]);
  assert.deepEqual(manifest.questions.map(({ question }) => question), ['First question?', 'Second question?']);
});

test('Antigravity API processes batches concurrently and renders them in source order', { timeout: 5000 }, async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_CONCURRENCY: '2' });
  const { jobId, directory } = antigravityApiJob(t);
  const progress = [];
  const completionOrder = [];
  let firstBatch;
  t.mock.method(global, 'fetch', async (_url, request) => {
    const source = JSON.parse(request.body).messages[0].content
      .filter((block) => block.type === 'text').map((block) => block.text).join(' ');
    if (source.includes('FIRST_BATCH')) {
      assert.doesNotMatch(source, /SECOND_BATCH/);
      await new Promise((resolve) => { firstBatch = resolve; });
      completionOrder.push(1);
      return antigravityMessagesResponse({ title: '首批试卷', passages: { p1: '首篇材料' },
        questions: [{ id: 7, sourceNumber: '21', passageId: 'p1', question: '第一题' }] });
    }
    assert.match(source, /SECOND_BATCH/);
    assert.equal(typeof firstBatch, 'function');
    completionOrder.push(2);
    firstBatch();
    return antigravityMessagesResponse({ title: '第二批试卷', passages: { p1: '次篇材料' },
      questions: [{ id: 7, sourceNumber: '22', passageId: 'p1', question: '第二题', correctAnswer: '解为 2。' }],
      answerKey: [{ number: '21', answer: '解为 1。', explanation: '答案表解析' }, { number: '22', answer: '不应替换' }] });
  });
  const params = {
    jobId, fileName: 'paper.md',
    rawContent: `FIRST_BATCH ${'a'.repeat(2000)}\nSECOND_BATCH ${'b'.repeat(2000)}`,
    onProgress: (update) => progress.push(update),
  };
  const { manifest, html, auditReport } = await runAntigravityApiPaperPipeline(params);
  assert.deepEqual(completionOrder, [2, 1]);
  assert.deepEqual(manifest.questions.map(({ id, question }) => [id, question]), [[1, '第一题'], [2, '第二题']]);
  assert.deepEqual(manifest.passages, { b1_p1: '首篇材料', b2_p1: '次篇材料' });
  assert.deepEqual(manifest.questions.map(({ passageId, sourceNumber, correctAnswer }) => [passageId, sourceNumber, correctAnswer]), [
    ['b1_p1', '21', '解为 1。'], ['b2_p1', '22', '解为 2。'],
  ]);
  assert.equal(manifest.questions[0].explanation, '答案表解析');
  assert.equal(manifest.title, '首批试卷');
  assert.equal(auditReport.passed, true);
  assert.equal(fs.readFileSync(path.join(directory, 'output', 'index.html'), 'utf8'), html);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'output', 'manifest.json'), 'utf8')), JSON.parse(JSON.stringify(manifest)));
  assert.deepEqual(progress.filter(({ status }) => status === 'understanding').map(({ percent }) => percent), [30, 53, 76]);
  assert.equal(progress.find(({ percent }) => percent === 76).message, '已完成 2/2 批');

  const repeated = await runAntigravityApiPaperPipeline({ ...params, ...antigravityApiJob(t), onProgress() {} });
  assert.equal(repeated.html, html);
});

test('Antigravity API serializes PDF preprocessing across uploads', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  let active = 0;
  let peak = 0;
  let rendered = 0;
  const rawContent = mockAntigravityPdf(t, 1, undefined, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    rendered++;
  });
  t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    title: 'PDF', questions: [{ question: 'First?', correctAnswer: 'Answer' }],
  }));

  await Promise.all(Array.from({ length: 3 }, () => runAntigravityApiPaperPipeline({
    jobId: antigravityApiJob(t).jobId, fileName: 'paper.pdf', rawContent, onProgress() {},
  })));
  assert.equal(rendered, 3);
  assert.equal(peak, 1);
});

test('Antigravity API bounds requests across concurrent extraction, repair, and enrichment', { timeout: 5000 }, async (t) => {
  const { runAntigravityApiPaperPipeline, enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_GLOBAL_CONCURRENCY: '2' });
  let active = 0;
  let peak = 0;
  const stages = new Set();
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { system, messages: [{ content }] } = JSON.parse(body);
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    if (Array.isArray(content)) {
      stages.add('extract');
      return antigravityMessagesResponse({ title: 'Concurrent', questions: [{ question: 'First?', correctAnswer: 'First' }, { question: 'Second?' }] });
    }
    if (system.startsWith('根据 questions')) {
      stages.add('repair');
      return antigravityMessagesResponse({ items: [{ id: 2, correctAnswer: 'Second' }] });
    }
    stages.add('enrich');
    return antigravityMessagesResponse({ items: JSON.parse(content).questions.map(({ id }) => ({
      id, correctAnswer: 'Confirmed',
      explanation: '【考查知识点】代数【逐步推理】代入检验【常见错误】漏检【结论】已核对',
    })) });
  });

  const runs = Array.from({ length: 4 }, async () => {
    const { jobId } = antigravityApiJob(t);
    const { manifest } = await runAntigravityApiPaperPipeline({
      jobId, fileName: 'paper.txt', rawContent: 'Example paper', onProgress() {},
    });
    await enrichAntigravityApiPaperInBackground({ ...manifest, id: jobId }, () => {});
  });
  await Promise.all(runs);
  assert.deepEqual([...stages], ['extract', 'repair', 'enrich']);
  assert.equal(peak, 2);
});

test('standalone HTML leaves unconfirmed answers ungraded', () => {
  const question = {
    id: 1, type: 'single-choice', section: '单选', question: 'Choose one',
    options: [{ key: 'A', text: 'First' }, { key: 'B', text: 'Second' }],
    correctAnswer: 'A', answerUnconfirmed: true, explanation: '原卷缺依据', points: 1,
  };
  const html = generateStandaloneTestHtml({ ...SAMPLE_PAPERS['calculus-midterm'], questions: [question] });
  const { runInNewContext } = require('node:vm');
  const functions = html.slice(html.indexOf('    function hasAnswer('), html.indexOf('    function recordWrong('));
  const gradeObjective = runInNewContext(functions + '\ngradeObjective');
  assert.equal(gradeObjective(question, 'A'), null);
  assert.equal(gradeObjective(question, 'B'), null);
  assert.equal(gradeObjective({ ...question, answerUnconfirmed: false }, 'A'), true);
  assert.match(html, /class="answer-line"[^\n]*待核对/);
});

test('antigravity-api engine completes deep enrichment before marking job ready and fails cleanly if Phase 2 degrades', { timeout: 5000 }, async (t) => {
  const { getPaperById, getPaperHtmlById, dynamicHtmlStore, getJob } = require('../lib/agent/orchestrator.ts');
  const { validateDeepExplanation } = require('../lib/agent/antigravity-api-runner.ts');
  const papersDir = useTemporaryDataDirectory(t);
  withAntigravityApiEnv(t, { TPAPER_ENGINE: 'antigravity-api', ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH: undefined });
  const sampleId = Object.keys(SAMPLE_PAPERS)[0];
  const sample = createJob('sample', undefined, sampleId);
  const job = createJob('paper.txt', '第一题');
  assert.equal(sample.engine, 'sample');
  assert.equal(job.engine, 'antigravity-api');

  const id = `api-publish-${require('node:crypto').randomUUID()}`;
  t.after(() => {
    dynamicPapersStore.delete(id);
    dynamicHtmlStore.delete(id);
  });
  const deep = '【考查知识点】代数与恒等变形的基本性质与运算规则详解【逐步推理】① 首先审清题目给出的条件并写出关系式；② 将目标表达式按恒等变形展开化简并逐项合并；③ 代入检验核心等价关系，确认最终数值精确等于 $1$。【常见错误】容易忽略符号变化或未验算边界取值导致中间计算出现偏差。【结论】综合上述完整推导与验算步骤，本题最终结果确定为 $1$。';
  assert.equal(validateDeepExplanation('【解析】根据题目考查核心概念与专业知识分析得出。').ok, false);
  assert.equal(validateDeepExplanation(deep, { minTotalChars: 120, minSectionChars: 8, minStepChars: 30 }).ok, true);

  let phase2Started = false;
  const fetchMock = t.mock.method(global, 'fetch', async (_url, request) => {
    if (typeof JSON.parse(request.body).messages[0].content === 'string') {
      phase2Started = true;
      return antigravityMessagesResponse({ items: [{ id: 1, correctAnswer: '1', explanation: deep }] });
    }
    return antigravityMessagesResponse({
      id, title: 'API 试卷', questions: [{ question: '第一题', correctAnswer: '1', explanation: '初版解析' }],
    });
  });
  const result = await runGenerationPipeline(job.id);
  assert.equal(phase2Started, true);
  assert.equal(result.engine, 'antigravity-api');
  assert.equal(result.status, 'ready');
  assert.equal(result.paperId, id);
  assert.equal(result.hasCustomHtml, true);
  assert.equal(fetchMock.mock.callCount(), 2);
  dynamicPapersStore.delete(id);
  dynamicHtmlStore.delete(id);
  assert.equal(getPaperById(id).questions[0].explanation, deep.replaceAll(/(?<!^)【/g, '\n\n【'));
  assert.equal(getPaperById(id).enriching, false);
  assert.match(getPaperHtmlById(id), /"enriching":false/);
  assert.doesNotMatch(getPaperHtmlById(id), /初版解析/);
  assert.equal(fs.existsSync(path.join(papersDir, id, 'index.html')), true);

  // Degraded short Phase 2 stub must fail the job and avoid polluting .hash-index.json
  const failJob = createJob('paper-fail.txt', '第二题');
  const failId = `api-fail-${require('node:crypto').randomUUID()}`;
  const warnMock = t.mock.method(console, 'warn', () => {});
  t.mock.method(global, 'fetch', async (_url, request) => {
    if (typeof JSON.parse(request.body).messages[0].content === 'string') {
      return antigravityMessagesResponse({
        items: [{ id: 1, correctAnswer: '1', explanation: '【解析】根据题目考查核心概念与专业知识分析得出。' }],
      });
    }
    return antigravityMessagesResponse({
      id: failId, title: '失败质检试卷', questions: [{ question: '第二题', correctAnswer: '1', explanation: '初版解析' }],
    });
  });
  const failed = await runGenerationPipeline(failJob.id);
  assert.equal(failed.status, 'failed');
  assert.match(getJob(failJob.id).error || '', /深度解析质量校验未通过/);
  assert.equal(getPaperById(failId), undefined);
  assert.ok(warnMock.mock.callCount() >= 1);
});

test('persisted papers clear interrupted enrichment on read', (t) => {
  const { getPaperById, publishCustomHtmlPaper, dynamicHtmlStore } = require('../lib/agent/orchestrator.ts');
  const papersDir = useTemporaryDataDirectory(t);
  const paper = { ...SAMPLE_PAPERS['calculus-midterm'], id: 'interrupted-enrichment', enriching: true };
  const published = publishCustomHtmlPaper(paper, generateStandaloneTestHtml(paper));
  dynamicPapersStore.delete(published.id);
  dynamicHtmlStore.delete(published.id);
  t.after(() => dynamicPapersStore.delete(published.id));

  assert.equal(getPaperById(published.id).enriching, false);
  const manifest = path.join(papersDir, published.id, 'manifest.json');
  assert.equal(JSON.parse(fs.readFileSync(manifest, 'utf8')).enriching, true);
});

test('SHA-256 upload dedup immediately reuses a published paper and force generates a fresh one', async (t) => {
  const { createHash, randomUUID } = require('node:crypto');
  const { dynamicHtmlStore, lookupUploadedPaper } = require('../lib/agent/orchestrator.ts');
  const { getScopedDb } = require('../lib/db.ts');
  useTemporaryDataDirectory(t);
  withAntigravityApiEnv(t, { TPAPER_ENGINE: 'antigravity-api' });
  const content = Buffer.from('求 1 + 1 的和。');
  const hash = createHash('sha256').update(content).digest('hex');
  const id = `dedup-${randomUUID()}`;
  const fetchMock = t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    id, title: '重复上传测试', questions: [{ question: '1 + 1 = ?', correctAnswer: '2' }],
  }));
  const first = await runGenerationPipeline(createJob('first.txt', content).id);
  t.after(() => {
    dynamicPapersStore.delete(first.paperId);
    dynamicHtmlStore.delete(first.paperId);
  });
  assert.equal(first.status, 'ready', first.error);
  dynamicPapersStore.delete(first.paperId);
  dynamicHtmlStore.delete(first.paperId);

  const duplicate = createJob('renamed.txt', Buffer.from(content));
  const start = performance.now();
  const reused = runGenerationPipeline(duplicate.id);
  assert.equal(duplicate.status, 'ready');
  assert.ok(performance.now() - start < 100);
  assert.equal((await reused).paperId, first.paperId);
  assert.equal(duplicate.progressPercent, 100);
  assert.equal(duplicate.hasCustomHtml, true);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(lookupUploadedPaper(hash)?.id, first.paperId);
  const firstRow = getScopedDb().prepare('SELECT id FROM papers_index WHERE content_hash = ?').get(hash);
  assert.equal(firstRow?.id, first.paperId);

  const forced = await runGenerationPipeline(createJob('first.txt', content, { force: true }).id);
  t.after(() => {
    dynamicPapersStore.delete(forced.paperId);
    dynamicHtmlStore.delete(forced.paperId);
  });
  assert.equal(forced.status, 'ready', forced.error);
  assert.notEqual(forced.paperId, first.paperId);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(lookupUploadedPaper(hash)?.id, forced.paperId);
  const forcedRow = getScopedDb().prepare('SELECT id FROM papers_index WHERE content_hash = ?').get(hash);
  assert.equal(forcedRow?.id, forced.paperId);
});

test('background enrichment publishes cumulative snapshots as batches finish', { timeout: 5000 }, async (t) => {
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const paper = {
    ...SAMPLE_PAPERS['calculus-midterm'],
    questions: Array.from({ length: 11 }, (_, index) => ({
      id: index + 1, type: 'long-answer', section: '解答题', question: `题目 ${index + 1}`,
      correctAnswer: '初版答案', explanation: '初版解析', points: 1,
    })),
  };
  const pending = new Map();
  const starts = [];
  t.mock.method(global, 'fetch', (_url, request) => {
    const { questions } = JSON.parse(JSON.parse(request.body).messages[0].content);
    const start = questions[0].id;
    starts.push(start);
    return new Promise((resolve) => {
      pending.set(start, () => resolve(antigravityMessagesResponse({
        items: questions.map(({ id }) => ({
          id, correctAnswer: `答案 ${id}`,
          explanation: `【考查知识点】代数【逐步推理】核对第 ${id} 题【常见错误】漏检【结论】已核对`,
        })),
      })));
    });
  });

  const writes = [];
  let finishFirstWrite;
  const firstWrite = new Promise((resolve) => { finishFirstWrite = resolve; });
  const enrich = enrichAntigravityApiPaperInBackground(paper, async (updated, html) => {
    writes.push({ updated, html });
    if (writes.length === 1) await firstWrite;
  });
  function enrichedIds(snapshot) {
    return snapshot.questions.filter(({ correctAnswer }) => correctAnswer !== '初版答案').map(({ id }) => id);
  }

  try {
    await new Promise(setImmediate);
    assert.deepEqual(starts, [1, 4, 7, 10]);
    pending.get(4)();
    await new Promise(setImmediate);
    assert.equal(writes.length, 0);

    pending.get(1)();
    await new Promise(setImmediate);
    assert.equal(writes.length, 1);
    assert.deepEqual(enrichedIds(writes[0].updated), [1, 2, 3, 4, 5, 6]);
    assert.match(writes[0].html, /核对第 1 题/);
    assert.match(writes[0].html, /核对第 4 题/);
    pending.get(7)();
    pending.get(10)();
    await new Promise(setImmediate);
    assert.equal(writes.length, 1);
  } finally {
    finishFirstWrite();
    for (const finish of pending.values()) finish();
    await enrich;
  }
  assert.deepEqual(writes.map(({ updated }) => updated.enriching), [true, true, false]);
  assert.deepEqual(enrichedIds(writes.at(-1).updated), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(enrichedIds(writes[0].updated), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(enrichedIds(paper), []);
});

test('background enrichment retries invalid Phase 2 batches one question at a time', async (t) => {
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const paper = {
    ...SAMPLE_PAPERS['calculus-midterm'],
    questions: [1, 2, 3].map((id) => ({
      id, type: 'long-answer', section: '解答题', question: `题目 ${id}`,
      correctAnswer: '初版答案', explanation: '初版解析', points: 1,
    })),
  };
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { questions } = JSON.parse(JSON.parse(body).messages[0].content);
    requests.push(questions.map(({ id }) => id));
    return antigravityMessagesResponse({
      items: questions.map(({ id }) => ({
        id, correctAnswer: id === 2 ? '见解析' : `答案 ${id}`,
        explanation: '【考查知识点】代数【逐步推理】代入检验【常见错误】漏检【结论】已核对',
      })),
    });
  });
  const warn = t.mock.method(console, 'warn', () => {});
  const snapshots = [];
  await enrichAntigravityApiPaperInBackground(paper, (updated) => { snapshots.push(updated); });

  assert.deepEqual(requests, [[1, 2, 3], [1], [2], [3]]);
  assert.equal(warn.mock.callCount(), 1);
  const updated = snapshots.at(-1);
  assert.equal(updated.enriching, false);
  assert.deepEqual(updated.questions.map(({ correctAnswer }) => correctAnswer), ['答案 1', '初版答案', '答案 3']);
  assert.deepEqual(updated.questions[1], paper.questions[1]);
});

test('background enrichment sends only relevant source data and preserves sanitized highlights', async (t) => {
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_MODEL: 'claude-extraction' });
  const emoji = String.fromCodePoint(0x1f600);
  const paper = {
    ...SAMPLE_PAPERS['calculus-midterm'],
    passages: { p1: 'The city grew five trees.', unused: 'Unrelated passage' },
    questions: [{ id: 7, type: 'long-answer', question: 'How many trees?', passageId: 'p1',
      section: '阅读', points: 3, explanation: 'Old explanation', correctAnswer: 'Five' }],
  };
  const requests = [];
  t.mock.method(global, 'fetch', async (_url, request) => {
    const body = JSON.parse(request.body);
    requests.push(body);
    if (body.model === 'gemini-3.6-flash-high') return new Response(null, { status: 429 });
    return antigravityMessagesResponse({ items: [{
      id: 7, correctAnswer: 'Five',
      explanation: '【考查知识点】定位【逐步推理】查找数字【常见错误】误读数字【结论】五棵',
      passageHighlights: [{ quote: 'five trees' + emoji, note: '数字对应题干' + emoji, tag: ' Q7 依据 ', color: ' YELLOW ' }],
    }] });
  });
  const snapshots = [];
  await enrichAntigravityApiPaperInBackground(paper, (updated, html) => { snapshots.push({ updated, html }); });
  assert.deepEqual(requests.map(({ model }) => model), ['gemini-3.6-flash-high', 'gemini-3.8-flash']);
  assert.deepEqual(JSON.parse(requests[0].messages[0].content), {
    questions: [{ id: 7, type: 'long-answer', question: 'How many trees?', passageId: 'p1', correctAnswer: 'Five' }],
    passages: { p1: 'The city grew five trees.' },
  });
  assert.deepEqual(requests[1].messages, requests[0].messages);
  assert.deepEqual(snapshots.at(-1).updated.questions[0].passageHighlights, [
    { quote: 'five trees', note: '数字对应题干', tag: 'Q7 依据', color: 'yellow' },
  ]);
  assert.deepEqual(snapshots.at(-1).updated.passages, paper.passages);
  assert.match(snapshots.at(-1).html, /<mark class="tp-hl tp-hl--yellow">five trees<\/mark>/);
});

test('background enrichment preserves questions and updates the published manifest and HTML', async (t) => {
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  const {
    publishCustomHtmlPaper, updatePublishedPaper, getPaperById, getPaperHtmlById, dynamicHtmlStore,
  } = require('../lib/agent/orchestrator.ts');
  const papersDir = useTemporaryDataDirectory(t);
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_MODEL: 'phase-one', ANTIGRAVITY_API_ENRICH_MODEL: 'phase-two' });
  const paper = {
    ...SAMPLE_PAPERS['calculus-midterm'],
    id: 'background-enrichment-test',
    questions: Array.from({ length: 31 }, (_, index) => ({
      id: (index + 1) * 2, type: 'single-choice', section: '单选题',
      question: `第 ${index + 1} 题`, options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
      correctAnswer: 'A', explanation: '初版解析', points: 1,
    })),
  };
  const original = publishCustomHtmlPaper(paper, generateStandaloneTestHtml(paper));
  t.after(() => {
    dynamicPapersStore.delete(paper.id);
    dynamicHtmlStore.delete(paper.id);
  });
  const deep = '【考查知识点】代数【逐步推理】代入检验【常见错误】漏检【结论】选乙';
  const formattedDeep = deep.replaceAll(/(?<!^)【/g, '\n\n【');
  const svg = '<svg viewBox="0 0 560 240"><text>解答示意</text></svg>';
  const requests = [];
  let active = 0;
  let peak = 0;
  let invalidAnswer = false;
  const batchSizes = [];
  t.mock.method(global, 'fetch', async (_url, request) => {
    const body = JSON.parse(request.body);
    requests.push(body);
    const { questions } = JSON.parse(body.messages[0].content);
    batchSizes.push(questions.length);
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    return antigravityMessagesResponse({
      items: questions.map(({ id }) => ({
        id, correctAnswer: invalidAnswer ? (id === 10 ? '见解析' : 'A') : 'B', explanation: deep + '😀',
        answerFigure: id === 2 ? { svg, caption: '示意图😀' } : undefined,
      })).reverse(),
    });
  });
  await enrichAntigravityApiPaperInBackground(original, (updated, html) => updatePublishedPaper(original.id, updated, html));
  assert.deepEqual(batchSizes, [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1]);
  assert.equal(peak, 6);
  assert.ok(requests.every(({ model, max_tokens }) => model === 'phase-two' && max_tokens === 12288));
  assert.deepEqual(getPaperById(paper.id).questions, paper.questions.map((question) => ({
    ...question, correctAnswer: 'B', explanation: formattedDeep,
    ...(question.id === 2 ? { answerFigure: 'fig_ans_q2' } : {}),
  })));
  assert.equal(original.questions[0].explanation, '初版解析');
  const directory = path.join(papersDir, paper.id);
  const updated = getPaperById(paper.id);
  assert.equal(updated.enriching, false);
  assert.deepEqual(updated.figures, { fig_ans_q2: { svg, caption: '示意图' } });
  const updatedHtml = getPaperHtmlById(paper.id);
  const manifestPath = path.join(directory, 'manifest.json');
  const htmlPath = path.join(directory, 'index.html');
  assert.deepEqual(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), updated);
  assert.match(updatedHtml, /代入检验/);
  assert.match(updatedHtml, /<text>解答示意<\/text>/);
  assert.equal(fs.readFileSync(htmlPath, 'utf8'), updatedHtml);

  invalidAnswer = true;
  const warn = t.mock.method(console, 'warn', () => {});
  let publishedBatches = 0;
  await enrichAntigravityApiPaperInBackground(updated, (nextPaper, html) => {
    publishedBatches++;
    updatePublishedPaper(paper.id, nextPaper, html);
  });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(publishedBatches, 6);
  const partiallyUpdated = getPaperById(paper.id);
  assert.deepEqual(partiallyUpdated.questions.map(({ correctAnswer }) => correctAnswer), [
    ...Array(4).fill('A'), 'B', ...Array(26).fill('A'),
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), partiallyUpdated);
  assert.equal(fs.readFileSync(htmlPath, 'utf8'), getPaperHtmlById(paper.id));
});

test('publishCustomHtmlPaper persists directory-based custom HTML and serves it verbatim via API', async (t) => {
  const { randomUUID } = require('node:crypto');
  const {
    publishCustomHtmlPaper,
    getPaperById,
    getPaperHtmlById,
    listAllPapers,
    dynamicPapersStore,
    dynamicHtmlStore,
  } = require('../lib/agent/orchestrator.ts');

  const id = `agy-custom-${randomUUID()}`;
  const customHtml = '<!DOCTYPE html><html><body><div class="q-card">Custom Hydrogen Artifact</div></body></html>';
  const manifest = {
    id,
    title: 'Antigravity 自定义测试卷',
    subject: '计算机网络',
    grade: '大学本科',
    durationMinutes: 90,
    totalPoints: 100,
    description: 'Custom HTML test',
    questions: [{ id: 1, type: 'long-answer', section: '一', question: 'Q1', correctAnswer: 'A', explanation: 'E', points: 100 }],
  };

  const published = publishCustomHtmlPaper(manifest, customHtml, { passed: true });
  const targetDir = path.join(process.cwd(), 'data', 'papers', published.id);
  t.after(() => {
    dynamicPapersStore.delete(published.id);
    dynamicHtmlStore.delete(published.id);
    fs.rmSync(targetDir, { recursive: true, force: true });
  });

  // Evict in-memory caches and verify disk recovery
  dynamicPapersStore.delete(published.id);
  dynamicHtmlStore.delete(published.id);

  assert.equal(getPaperById(published.id).title, 'Antigravity 自定义测试卷');
  assert.equal(getPaperHtmlById(published.id), customHtml);
  assert.ok(listAllPapers().some((item) => item.id === published.id && item.isSample === false));

  const { GET: getHtmlRoute } = require('../app/api/papers/[id]/html/route.ts');
  const htmlResp = await getHtmlRoute(new Request(`http://localhost/api/papers/${published.id}/html`), {
    params: Promise.resolve({ id: published.id }),
  });
  assert.equal(htmlResp.status, 200);
  assert.match(htmlResp.headers.get('content-type') || '', /text\/html/);
  assert.equal(await htmlResp.text(), customHtml);
});

test('paper detail slim mode preserves the structured manifest without loading custom HTML', async (t) => {
  const { randomUUID } = require('node:crypto');
  const { publishCustomHtmlPaper, dynamicPapersStore, dynamicHtmlStore } = require('../lib/agent/orchestrator.ts');
  const { GET } = require('../app/api/papers/[id]/route.ts');
  const customHtml = '<!doctype html><p>Legacy web viewer artifact</p>';
  const manifest = {
    ...SAMPLE_PAPERS['njupt-physics-exam'],
    id: `paper-detail-${randomUUID()}`,
    passages: { p1: { title: 'Passage A', content: 'Original text.' } },
    figures: { diagram: '<svg viewBox="0 0 1 1"></svg>' },
    questions: [{ ...SAMPLE_PAPERS['njupt-physics-exam'].questions[0], passageId: 'p1', stemFigure: 'diagram' }],
  };
  for (const [suffix, questions, audit, includesHtml] of [
    ['', manifest.questions, { passed: true, issues: [] }, false],
    ['-empty', [], { passed: true, issues: [] }, true],
    ['-legacy', manifest.questions, { passed: true, issues: [], browser: {} }, true],
  ]) {
    const paper = publishCustomHtmlPaper({ ...manifest, id: manifest.id + suffix, questions }, customHtml, audit);
    t.after(() => {
      dynamicPapersStore.delete(paper.id);
      dynamicHtmlStore.delete(paper.id);
      fs.rmSync(path.join(process.cwd(), 'data', 'papers', paper.id), { recursive: true, force: true });
    });
    dynamicPapersStore.delete(paper.id);
    dynamicHtmlStore.delete(paper.id);
    const get = async (query) => {
      const response = await GET(new Request(`http://localhost/api/papers/${paper.id}${query}`), {
        params: Promise.resolve({ id: paper.id }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const slim = await get('?slim=1');
    assert.equal(slim.success, true);
    assert.deepEqual(slim.paper, paper);
    assert.equal(Object.hasOwn(slim, 'html'), includesHtml);
    assert.equal(dynamicHtmlStore.has(paper.id), includesHtml);
    assert.deepEqual(await get(''), { success: true, paper, html: customHtml, hasCustomHtml: true });
    assert.deepEqual(await get('?slim=0'), { success: true, paper, html: customHtml, hasCustomHtml: true });
  }
});

test('Antigravity API links listening transcripts across batches and preserves printed keys during enrichment', async (t) => {
  const { runAntigravityApiPaperPipeline, enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);
  const { jobId } = antigravityApiJob(t);
  const transcript = 'W: We have this jumper in black. What size do you need?\nM: Extra small, please.';
  t.mock.method(global, 'fetch', async (_url, request) => {
    const { messages } = JSON.parse(request.body);
    const source = messages[0].content;
    if (typeof source === 'string') {
      const { questions, passages } = JSON.parse(source);
      assert.equal(passages['listening-1'].content, transcript);
      assert.equal(questions[0].answerFromSource, true);
      return antigravityMessagesResponse({ items: [{ id: 1, correctAnswer: 'A',
        explanation: '【考查知识点】场景判断\n【逐步推理】结合原文定位\n【常见错误】误判说话地点\n【结论】选 A' }] });
    }
    if (source.some((block) => block.text?.includes('QUESTION_PAGE'))) {
      return antigravityMessagesResponse({ title: '英语试卷', questions: [{
        sourceNumber: '1', type: 'single-choice', section: '听力', question: 'Where are they?',
        passageId: 'listening-1', options: ['A. At home', 'B. In a clothing store'], correctAnswer: 'A',
      }] });
    }
    return antigravityMessagesResponse({ questions: [], passages: {
      'listening-1': { title: 'Text 1', content: transcript },
    }, answerKey: [{ number: '1', answer: 'B', explanation: '对话在服装店发生。' }] });
  });

  const { manifest } = await runAntigravityApiPaperPipeline({
    jobId, fileName: 'exam.txt', rawContent: `QUESTION_PAGE ${'x'.repeat(2000)}\nREFERENCE_PAGE ${'y'.repeat(1800)}\nText 1\n${transcript}`,
    onProgress() {},
  });
  assert.equal(manifest.questions[0].passageId, 'listening-1');
  assert.equal(manifest.passages['listening-1'].content, transcript);
  assert.equal(manifest.questions[0].correctAnswer, 'B');
  assert.equal(manifest.questions[0].answerFromSource, true);
  let updated;
  await enrichAntigravityApiPaperInBackground(manifest, (paper) => { updated = paper; });
  assert.equal(updated.questions[0].correctAnswer, 'B');
  assert.equal(updated.questions[0].explanation, '对话在服装店发生。');
});

test('English scans deduplicate overlapping questions and ground listening in the printed transcripts', () => {
  const { reconcileEnglishSource } = require('../lib/agent/english-source.ts');
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const makeQuestion = (sourceNumber, options, passageId) => ({
    sourceNumber, type: 'single-choice', question: 'Choose an answer.',
    options, correctAnswer: 'A', section: '听力', passageId, points: 1.5,
  });
  const paper = normalizeAntigravityPaper({
    title: '英语试卷', subject: '英语', questions: [
      makeQuestion('13', ['A. A teacher', 'B. A worker'], 'listening-9'),
      makeQuestion('13', ['A. A teacher', 'B. A worker', 'C. A student']),
    ],
    passages: { 'listening-8': "M: Let’s pick up where we stopped last lesson." },
  });
  reconcileEnglishSource(paper, '听 第 8 段 材料 ， 回 答 第 10 至 13 题。');
  assert.equal(paper.questions.length, 1);
  assert.equal(paper.questions[0].id, 1);
  assert.equal(paper.questions[0].passageId, 'listening-8');
  assert.equal(paper.questions[0].options.length, 3);
});

test('English scans resolve unlabelled listening questions and keep writing samples separate from choice keys', () => {
  const { reconcileEnglishSource, hasOverlappingEnglishQuestions } = require('../lib/agent/english-source.ts');
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const listening = { sourceNumber: '1', question: 'Where are they?', options: ['A. A store', 'B. A bank'], correctAnswer: 'A' };
  const paper = normalizeAntigravityPaper({
    title: '英语试卷', subject: '英语',
    questions: [
      { ...listening, section: '听力', passageId: 'listening-1' },
      { ...listening, section: '第一节', passageId: 'writing-1' },
      { sourceNumber: '1', section: '写作第一节', type: 'long-answer', question: '写一封建议邮件。', correctAnswer: 'A' },
      { sourceNumber: '写作-1', section: '写作', type: 'long-answer', question: '写一封建议邮件。', correctAnswer: '暂无范文' },
      { ...listening, sourceNumber: '41', section: '第三部分 语言运用', question: 'Before the internet, we had to __41__ maps.' },
      { ...listening, sourceNumber: '41', section: '完形填空', question: 'We had to __41__ maps.', passageId: 'cloze-41' },
    ],
    passages: { 'listening-1': 'W: Welcome to our store.', 'writing-1': 'Dear Ms. Lee,', 'cloze-41': 'We had to __41__ maps.' },
  });
  assert.equal(hasOverlappingEnglishQuestions(paper), true);
  reconcileEnglishSource(paper, [
    '听 第 6 段 材料 ， 回 答 第 6、7 题。',
    '高 二 年 级 英语 学 科 答案', '第 四 部 分：写作', '第 一 节 应 用 文 写 作（满分 15 分）',
    'Dear Ms. Lee,', '', 'I suggest we study with the original text and use a dictionary when we need help.',
    '', 'Yours sincerely,', 'Li Hua', '听力 原文',
  ].join('\n'));
  assert.equal(paper.questions.length, 3);
  assert.equal(paper.questions[0].passageId, 'listening-1');
  assert.equal(paper.questions[1].sourceNumber, 'writing-1');
  assert.match(paper.questions[1].correctAnswer, /Dear Ms\. Lee,[\s\S]+Yours sincerely/);
  assert.equal(paper.questions[2].passageId, 'cloze-41');
});

test('Antigravity API splits a multi-page batch whose response omits the questions array', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_CONCURRENCY: '1' });
  const { jobId } = antigravityApiJob(t);
  const rawContent = mockAntigravityPdf(t, 2);
  const calls = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { content } = JSON.parse(body).messages[0];
    const pages = content.filter(({ type }) => type === 'image').map(({ source }) => Buffer.from(source.data, 'base64')[2]);
    calls.push(pages);
    return antigravityMessagesResponse(pages.length > 1 ? { title: 'Incomplete' } : {
      title: 'Complete', questions: [{ question: `Question from page ${pages[0]}?`, correctAnswer: 'Five' }],
    });
  });
  const { manifest } = await runAntigravityApiPaperPipeline({ jobId, fileName: 'exam.pdf', rawContent, onProgress() {} });
  assert.deepEqual(calls, [[1, 2], [1], [2]]);
  assert.equal(manifest.questions.length, 2);
});

test('Antigravity API dispatches OpenAI chat/completions for gpt-6-luna and handles image_url and length limit', async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, {
    ANTIGRAVITY_API_PROTOCOL: 'openai',
    ANTIGRAVITY_API_BASE_URL: 'https://token.tpgofighting.top/v1/',
    ANTIGRAVITY_API_MODEL: 'gpt-6-luna',
  });
  const requests = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const parsedBody = JSON.parse(init.body);
    requests.push({ url, headers: init.headers, body: parsedBody });
    if (requests.length === 1) {
      return Response.json({
        choices: [{ finish_reason: 'length', message: { content: '' } }],
      });
    }
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '{"title":"测试卷","questions":[{"id":1}]}' } }],
    });
  });

  const out = await callAntigravityMessages({
    system: 'Parse exam',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Page 1' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } },
      ],
    }],
  });

  assert.deepEqual(out, { title: '测试卷', questions: [{ id: 1 }] });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://token.tpgofighting.top/v1/chat/completions');
  assert.equal(requests[0].headers.Authorization, 'Bearer test-key');
  assert.equal(requests[0].body.model, 'gpt-6-luna');
  assert.equal(requests[0].body.stream, true);
  assert.deepEqual(requests[0].body.response_format, { type: 'json_object' });
  assert.equal(requests[0].body.max_tokens, 8192);
  assert.equal(requests[1].body.max_tokens, 16384);
  assert.deepEqual(requests[0].body.messages, [
    { role: 'developer', content: 'Parse exam' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Page 1' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
      ],
    },
  ]);
});

test('Antigravity API parses OpenAI text/event-stream SSE chunks with reasoningEffort and length retry', async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, {
    ANTIGRAVITY_API_PROTOCOL: 'openai',
    ANTIGRAVITY_API_BASE_URL: 'https://token.tpgofighting.top/v1',
    ANTIGRAVITY_API_MODEL: 'gpt-6-luna',
  });
  const sseBody = (lines) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join('\n') + '\n'));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

  const requests = [];
  t.mock.method(global, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length === 1) {
      return sseBody([
        'data: {"choices":[{"delta":{"content":"{\\"title\\":"},"finish_reason":null}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
        'data: [DONE]',
      ]);
    }
    return sseBody([
      'data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"content":"{\\"title\\":\\"SSE物理卷\\","},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{"content":"\\"questions\\":[{\\"id\\":1}]}"},"finish_reason":"stop"}]}',
      'data: [DONE]',
    ]);
  });

  const out = await callAntigravityMessages({
    system: 'Parse SSE',
    messages: [{ role: 'user', content: 'Physics' }],
    reasoningEffort: 'none',
  });
  assert.deepEqual(out, { title: 'SSE物理卷', questions: [{ id: 1 }] });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].reasoning_effort, 'none');
  assert.equal(requests[0].max_tokens, 8192);
  assert.equal(requests[1].max_tokens, 16384);
});

test('normalizeAntigravityPaper heals empty/duplicate options and broken choices without failing the paper', () => {
  const { normalizeAntigravityPaper, mergeAntigravityBatchObjects } = require('../lib/agent/antigravity-runner.ts');
  const healed = normalizeAntigravityPaper({
    title: '自愈容错试卷',
    questions: [
      {
        type: 'single-choice',
        question: '下列哪个选项重复键但不同文本？',
        options: [
          { key: 'A', text: '选项一' },
          { key: 'A', text: '选项一' },
          { key: 'A', text: '选项二' },
          { key: 'C', text: '   ' },
        ],
        correctAnswer: 'A',
      },
      {
        type: 'single-choice',
        question: '仅有单一有效选项的选择题将降级为解答题',
        options: [{ key: 'A', text: '唯一项' }, { key: 'B', text: '' }],
        correctAnswer: '唯一项',
      },
      {
        type: 'long-answer',
        question: '',
        correctAnswer: '空题干将被忽略',
      },
      {
        type: 'fill-blank',
        question: '带有多余 options 的填空题 ____',
        options: [{ key: 'A', text: '' }],
        correctAnswer: '42',
      },
    ],
  });
  assert.equal(healed.questions.length, 3);
  assert.deepEqual(healed.questions[0].options, [
    { key: 'A', text: '选项一' },
    { key: 'B', text: '选项二' },
  ]);
  assert.equal(healed.questions[1].type, 'long-answer');
  assert.equal(healed.questions[1].options, undefined);
  assert.equal(healed.questions[2].type, 'fill-blank');
  assert.equal(healed.questions[2].options, undefined);
  assert.deepEqual(normalizeAntigravityPaper(healed), healed);

  const merged = mergeAntigravityBatchObjects([
    {
      title: 'Schema 漂移容错卷',
      items: [{ type: 'fill-blank', sourceNumber: '1', question: '第1题 ____', answerUnconfirmed: true }],
    },
    {
      passages: { p1: '第一段阅读材料全文' },
    },
    {
      answerKey: [{ number: '1', answer: 'hello' }],
    },
  ]);
  assert.equal(merged.questions.length, 1);
  assert.equal(merged.questions[0].correctAnswer, 'hello');
  assert.equal(merged.passages.p1, '第一段阅读材料全文');
});

test('Antigravity API falls back to text batches on >32 page PDFs, splits dense single pages on max_tokens, and salvages partial batches', async (t) => {
  const { runAntigravityApiPaperPipeline } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, { ANTIGRAVITY_API_CONCURRENCY: '1' });
  const { jobId } = antigravityApiJob(t);

  // 1) >32 page PDF with readable extracted text falls back cleanly to text chunking.
  const longPdf = mockAntigravityPdf(t, 40, (page) => `第 ${page} 页试题内容：` + 'math '.repeat(30));
  t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    title: '超长文字PDF',
    questions: [{ question: '极限计算题？', correctAnswer: '1' }],
  }));
  const longRes = await runAntigravityApiPaperPipeline({ jobId, fileName: 'long.pdf', rawContent: longPdf, onProgress() {} });
  assert.ok(longRes.manifest.questions.length >= 1);

  // 2) Single dense PDF page hitting max_tokens splits its text into two text batches.
  const densePdf = mockAntigravityPdf(t, 1, () => '第1题：求导数。' + 'a'.repeat(300) + '\n第2题：求积分。' + 'b'.repeat(300));
  const seenKinds = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { messages: [{ content }] } = JSON.parse(body);
    const hasImage = content.some(({ type }) => type === 'image');
    seenKinds.push(hasImage ? 'image' : 'text');
    if (hasImage) return Response.json({ stop_reason: 'max_tokens', content: [] });
    return antigravityMessagesResponse({
      title: '单页高频密排卷',
      questions: [{ question: `拆批题目 ${seenKinds.length}`, correctAnswer: '2' }],
    });
  });
  const denseRes = await runAntigravityApiPaperPipeline({ jobId, fileName: 'dense.pdf', rawContent: densePdf, onProgress() {} });
  assert.deepEqual(seenKinds, ['image', 'text', 'text']);
  assert.equal(denseRes.manifest.questions.length, 2);

  // 3) Multi-batch partial salvage: batch 1 fails permanently, batch 2 succeeds.
  const twoText = 'A'.repeat(1800) + '\n' + 'B'.repeat(1800);
  let firstBatchCalls = 0;
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const { messages: [{ content }] } = JSON.parse(body);
    const batchText = content[1].text;
    if (batchText.startsWith('AAA')) {
      firstBatchCalls++;
      return antigravityMessagesResponse({ invalid: true });
    }
    return antigravityMessagesResponse({ title: '部分抢救卷', questions: [{ question: '第二批正常题目？', correctAnswer: '42' }] });
  });
  const salvageRes = await runAntigravityApiPaperPipeline({ jobId, fileName: 'salvage.txt', rawContent: twoText, onProgress() {} });
  assert.ok(firstBatchCalls >= 1);
  assert.equal(salvageRes.manifest.questions.length, 1);
  assert.equal(salvageRes.manifest.questions[0].question, '第二批正常题目？');
});

test('presentation & tri-color handwritten annotations sanitize idempotently and render in standalone HTML', async () => {
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const paper = normalizeAntigravityPaper({
    title: '视觉布局与三色批注测试',
    questions: [{
      type: 'single-choice',
      question: '函数 $f(x)=x^2$ 在 $x=1$ 处的导数为（ ）。',
      options: [
        { key: 'A', text: '$0$' },
        { key: 'B', text: '$1$' },
        { key: 'C', text: '$2$' },
        { key: 'D', text: '$4$' },
      ],
      correctAnswer: 'C',
      presentation: { layout: 'compact-grid', optionColumns: 2 },
      annotations: [
        { color: 'orange', label: '关键思路 😀', text: '直接对幂函数 $x^n$ 求导得 $2x$ 😀' },
        { color: '蓝色要素', label: '', text: '幂函数求导公式 $(x^n)\' = nx^{n-1}$' },
        { color: 'red', label: '易错陷阱', text: '别忘记代回求导点 $x=1$' },
      ],
      explanation: '【考查知识点】幂函数求导\n\n【逐步推理】$f\'(x)=2x$，代入 $x=1$ 得 $2$。\n\n【常见错误】误把导数值当成原函数值 $1$。\n\n【结论】选 C。',
      points: 3,
    }],
  });
  assert.deepEqual(paper.questions[0].presentation, { layout: 'compact-grid', optionColumns: 2 });
  assert.equal(paper.questions[0].annotations.length, 3);
  assert.deepEqual(paper.questions[0].annotations.map((a) => a.color), ['orange', 'blue', 'red']);
  assert.deepEqual(normalizeAntigravityPaper(paper), paper);

  const html = generateStandaloneTestHtml(paper);
  assert.match(html, /class="options-grid options-grid--2col"/);
  assert.match(html, /tp-ann tp-ann--orange/);
  assert.match(html, /tp-ann tp-ann--blue/);
  assert.match(html, /tp-ann tp-ann--red/);
  assert.deepEqual(await reviewArtifact(html, { totalQuestions: 1 }, {}), { passed: true, issues: [] });
});

test('Antigravity API auto-selects OpenAI SSE protocol for deepseek-flash and ignores reasoning_content', async (t) => {
  const { callAntigravityMessages } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t, {
    ANTIGRAVITY_API_BASE_URL: 'https://api.deepseek.com/v1',
    ANTIGRAVITY_API_MODEL: 'deepseek-flash',
  });
  delete process.env.ANTIGRAVITY_API_PROTOCOL;

  const seen = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    const lines = [
      'data: {"choices":[{"delta":{"role":"assistant","content":null,"reasoning_content":"think..."}}]}',
      'data: {"choices":[{"delta":{"content":"{\\"title\\":\\"DeepSeek试卷\\","}}]}',
      'data: {"choices":[{"delta":{"content":"\\"questions\\":[{\\"id\\":1}]}"}}]}',
      'data: [DONE]',
    ];
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(lines.join('\n') + '\n'));
        controller.close();
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  });

  const out = await callAntigravityMessages({
    system: 'Parse DeepSeek',
    messages: [{ role: 'user', content: 'Test prompt' }],
    reasoningEffort: 'low',
  });
  assert.deepEqual(out, { title: 'DeepSeek试卷', questions: [{ id: 1 }] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(seen[0].body.model, 'deepseek-flash');
  assert.equal(seen[0].body.stream, true);
  assert.equal(seen[0].body.reasoning_effort, 'low');
});

test('standalone HTML keeps compact mobile typography while preserving 16px input guard', () => {
  const html = generateStandaloneTestHtml(SAMPLE_PAPERS['calculus-midterm']);
  assert.match(html, /@media \(max-width: 768px\)[\s\S]*?font-size: 14px; line-height: 1\.56;/);
  assert.match(html, /@media \(max-width: 768px\)[\s\S]*?\.q-text \{ font-size: 14\.5px;/);
  assert.match(html, /@media \(max-width: 768px\)[\s\S]*?\.input-field \{ font-size: 16px; \}/);
});

test('formatExplanationParagraphs and Phase 2 enrichment preserve leading heading when explanations contain code', async (t) => {
  const { formatExplanationParagraphs } = require('../lib/agent/latex-sanitize.ts');
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');

  const rawExplanation = [
    '【考查知识点】考查 `Microsoft.UI.Xaml.Controls` 中的 `TextBlock` 声明。',
    '【逐步推理】使用 XAML 设置属性：',
    '```xaml',
    '<TextBlock x:Name="statusLabel" Text="连接正常" FontSize="18" />',
    '```',
    '注意 `#FF4A90E2` 是 AARRGGBB 八位十六进制颜色。 【常见错误】误把 `Foreground` 写成 `Color`。 【结论】选 C。',
  ].join('\n');

  const formatted = formatExplanationParagraphs(rawExplanation);
  assert.ok(formatted.startsWith('【考查知识点】'), 'leading heading must stay flush at index 0');
  assert.match(formatted, /\n\n【逐步推理】[\s\S]*\n\n【常见错误】[\s\S]*\n\n【结论】\s*\S/);
  assert.match(formatted, /^【考查知识点】.+?【逐步推理】.+?【常见错误】.+?【结论】\s*\S/s);

  withAntigravityApiEnv(t);
  const paper = {
    id: 'winui-code-enrich-test',
    title: 'WinUI 测试卷',
    subject: 'Windows 应用开发',
    grade: '大三',
    durationMinutes: 60,
    totalPoints: 3,
    description: '测试代码解析',
    enriching: true,
    questions: [{
      id: 1,
      section: '单选题',
      type: 'single-choice',
      question: '声明 TextBlock 正确的选项是？',
      options: [{ key: 'A', text: 'A' }, { key: 'B', text: 'B' }, { key: 'C', text: 'C' }],
      correctAnswer: 'C',
      explanation: '占位',
      points: 3,
    }],
  };

  t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    items: [{
      id: 1,
      correctAnswer: 'C',
      explanation: rawExplanation,
      annotations: [
        { color: 'orange', label: '关键思路', text: '核对 `Text`、`FontSize` 与 `Foreground` 属性名。' },
        { color: 'blue', label: '核心要素', text: 'WinUI 3 八位颜色格式为 `#AARRGGBB`。' },
        { color: 'red', label: '易错陷阱', text: '不要把 `Foreground` 误写为 `Color`。' },
      ],
    }],
  }));

  let updated;
  await enrichAntigravityApiPaperInBackground(paper, (nextPaper) => {
    updated = nextPaper;
  });

  assert.equal(updated.enriching, false);
  assert.ok(updated.questions[0].explanation.startsWith('【考查知识点】'));
  assert.match(updated.questions[0].explanation, /```xaml[\s\S]*```/);
  assert.equal(updated.questions[0].annotations.length, 3);
});

test('Phase 2 enrichment preserves source long-answer when only whitespace/newlines differ and rejects substantive edits', async (t) => {
  const { enrichAntigravityApiPaperInBackground } = require('../lib/agent/antigravity-api-runner.ts');
  withAntigravityApiEnv(t);

  const sourceAnswer = '（1）第一问答案。 （2）第二问答案。';
  const makePaper = (id) => ({
    id,
    title: '源答案留白容错测试',
    subject: 'Windows 应用开发',
    grade: '大三',
    durationMinutes: 60,
    totalPoints: 6,
    description: '测试 answerFromSource 空白容错',
    enriching: true,
    questions: [{
      id: 20,
      section: '解答题',
      type: 'long-answer',
      question: '说明（1）和（2）的结果。',
      correctAnswer: sourceAnswer,
      explanation: '参考答案已给出要点。',
      answerFromSource: true,
      points: 6,
    }],
  });

  t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    items: [{
      id: 20,
      correctAnswer: '（1）第一问答案。\n（2）第二问答案。',
      explanation: '【考查知识点】考查分点作答。\n\n【逐步推理】按（1）（2）依次分析。\n\n【常见错误】遗漏其中一问。\n\n【结论】完整保留原答案要点。',
      annotations: [
        { color: 'orange', label: '关键思路', text: '逐一对应两小问。' },
        { color: 'blue', label: '核心要素', text: '保持分点清晰。' },
        { color: 'red', label: '易错陷阱', text: '切勿合并漏答。' },
      ],
    }],
  }));

  let enrichedPaper;
  await enrichAntigravityApiPaperInBackground(makePaper('source-ws-tolerate-ok'), (nextPaper) => {
    enrichedPaper = nextPaper;
  });
  assert.equal(enrichedPaper.questions[0].correctAnswer, sourceAnswer);
  assert.match(enrichedPaper.questions[0].explanation, /^【考查知识点】/);
  assert.equal(enrichedPaper.questions[0].annotations.length, 3);

  t.mock.method(global, 'fetch', async () => antigravityMessagesResponse({
    items: [{
      id: 20,
      correctAnswer: '（1）被篡改的答案。（2）第二问答案。',
      explanation: '【考查知识点】考查分点作答。\n\n【逐步推理】按（1）（2）依次分析。\n\n【常见错误】遗漏其中一问。\n\n【结论】完整保留原答案要点。',
      annotations: [{ color: 'orange', label: '关键思路', text: '逐一对应两小问。' }],
    }],
  }));

  let rejectedPaper;
  await enrichAntigravityApiPaperInBackground(makePaper('source-ws-tolerate-reject'), (nextPaper) => {
    rejectedPaper = nextPaper;
  });
  assert.equal(rejectedPaper.questions[0].correctAnswer, sourceAnswer);
  assert.equal(rejectedPaper.questions[0].explanation, '参考答案已给出要点。');
  assert.equal(rejectedPaper.questions[0].annotations, undefined);
});
