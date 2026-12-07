const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

require('sucrase/register');

const { forAll, forAllAsync } = require('./pbt.cjs');
const {
  repairJsonLatexEscapes,
  sanitizeLatexString,
  wrapBareLatexAnswer,
  sanitizeSvgFigure,
  sanitizePaperFigures,
} = require('../lib/agent/latex-sanitize.ts');
const { extractJsonFromMarkdown } = require('../lib/llm/client.ts');
const { EMOJI } = require('../lib/emoji.ts');
const { normalizeAntigravityAnswer, normalizeAntigravityPaper, mergeAntigravityBatchObjects } = require('../lib/agent/antigravity-runner.ts');
const { generateStandaloneTestHtml, stringifyRenderableText } = require('../lib/html-generator.ts');
const { reconcileEnglishSource, hasOverlappingEnglishQuestions } = require('../lib/agent/english-source.ts');
const { summarizeCheckins } = require('../lib/checkin.ts');
const { isAdminEmail } = require('../lib/auth.ts');
const { parseUploadMode, parseMockConfig } = require('../lib/agent/mock-options.ts');
const {
  resolveSafeSubpath,
  isValidRuntimeVersion,
  isValidReleaseId,
  sha256Base64Url,
  sha256Hex,
  sha256ToUuid,
} = require('../lib/ota/updates.ts');

// 1. JSON LaTeX Escape Repair & Markdown JSON Extraction
const LATEX_CMDS = [
  '\\frac{1}{2}', '\\neq', '\\beta', '\\theta', '\\rho', '\\right|',
  '\\mathrm{x}', '\\text{值}', '\\times', '\\nabla', '\\notin', '\\bar{x}',
  '\\binom{n}{k}', '\\tau', '\\top', '\\tilde{y}',
];
const PROSE_LINES = ['next line', 'notebook', 'line two', 'step 1', 'item A'];

test('Property 1: JSON LaTeX escape repair preserves LaTeX commands and valid JSON escapes across raw, fenced, and trailing-comma variants', () => {
  forAll('json-latex-repair', { runs: 200 }, (rng) => {
    const fieldCount = rng.int(1, 4);
    const segments = [];
    for (let i = 0; i < fieldCount; i++) {
      const choice = rng.int(0, 3);
      if (choice === 0) segments.push({ kind: 'latex', value: rng.pick(LATEX_CMDS) });
      else if (choice === 1) segments.push({ kind: 'escaped', value: '\\' + rng.pick(LATEX_CMDS) });
      else if (choice === 2) segments.push({ kind: 'newline', prose: rng.pick(PROSE_LINES) });
      else segments.push({ kind: 'quote', word: rng.asciiWord(2, 6) });
    }
    return {
      key: 'field_' + rng.asciiWord(2, 6),
      segments,
      wrapper: rng.pick(['raw', 'fenced', 'trailing']),
    };
  }, ({ key, segments, wrapper }) => {
    let rawJsonVal = '';
    let expectedVal = '';
    for (const seg of segments) {
      if (rawJsonVal) { rawJsonVal += ' '; expectedVal += ' '; }
      if (seg.kind === 'latex') {
        rawJsonVal += seg.value;
        expectedVal += seg.value;
      } else if (seg.kind === 'escaped') {
        rawJsonVal += '\\\\' + seg.value.slice(2);
        expectedVal += seg.value.slice(1);
      } else if (seg.kind === 'newline') {
        rawJsonVal += '\\n' + seg.prose;
        expectedVal += '\n' + seg.prose;
      } else {
        rawJsonVal += '\\"' + seg.word + '\\"';
        expectedVal += '"' + seg.word + '"';
      }
    }
    const rawJson = `{"${key}":"${rawJsonVal}"}`;
    const expectedObj = { [key]: expectedVal };
    const repaired = repairJsonLatexEscapes(rawJson);
    assert.deepEqual(JSON.parse(repaired), expectedObj);
    const input = wrapper === 'fenced'
      ? '```json\n' + rawJson + '\n```'
      : wrapper === 'trailing'
        ? rawJson.slice(0, -1) + ',}'
        : rawJson;
    assert.deepEqual(extractJsonFromMarkdown(input), expectedObj);
  });
});

// 2. LaTeX Control-Char Sanitization & Idempotence
test('Property 2: sanitizeLatexString restores control characters, fixes math internals, leaves outside \\neq alone, and is idempotent', () => {
  const corruptedMap = [
    ['\x0crac{1}{2}', '\\frac{1}{2}'],
    ['\x08eta', '\\beta'],
    ['\x0dight|', '\\right|'],
    ['\x09heta', '\\theta'],
    ['\x09ext{x}', '\\text{x}'],
  ];
  const mathTokens = ['\neq', 'cdot', 'left.', 'right|', '\nabla', '\notin'];

  forAll('sanitize-latex-idempotent', { runs: 200 }, (rng) => {
    const corr = rng.pick(corruptedMap);
    const mathTok = rng.pick(mathTokens);
    const display = rng.bool();
    const pad = rng.bool() ? '  ' : ' ';
    const delim = display ? '$$' : '$';
    const outside = '\neq outside ' + rng.asciiWord(2, 5);
    return {
      text: `${delim}${pad}${corr[0]} ${mathTok} ${delim} / ${outside}`,
      corr,
      display,
      outside,
    };
  }, ({ text, corr, display, outside }) => {
    const out = sanitizeLatexString(text);
    assert.ok(!/[\x08\x09\x0c\x0d]/.test(out), `Control character remained in output: ${JSON.stringify(out)}`);
    assert.ok(out.includes(corr[1]), `Expected restored command ${corr[1]} in ${out}`);
    assert.ok(out.endsWith(outside), `Expected outside prose ${outside} preserved verbatim in ${out}`);
    if (!display) {
      assert.equal(/^\$[ \t]|[ \t]\$$/.test(out.split(' / ')[0]), false, 'Inline math should strip inner boundary spaces');
    } else {
      assert.ok(out.startsWith('$$ '), 'Display math should preserve inner boundary spacing');
    }
    assert.equal(sanitizeLatexString(out), out, 'sanitizeLatexString must be idempotent');
  });
});

// 3. Bare LaTeX Answer Wrapping & Protection
test('Property 3: wrapBareLatexAnswer protects delimiters/keys/plain text, wraps bare LaTeX in mixed CJK, and is idempotent', () => {
  const bareExprs = ['\\frac{1}{2}', '\\sqrt{2}', '\\lim_{x\\to 0} x', '\\sum_{i=1}^{n} i', '\\pi r^2'];
  const cjkPrefixes = ['答案是 ', '取 ', '令 ', '结果等于', '解：'];
  const choicePrefixes = ['', 'A. ', 'B、', 'C: ', 'D) '];

  forAll('wrap-bare-latex-already-delimited', { runs: 200 }, (rng) => {
    const expr = rng.pick(bareExprs);
    const kind = rng.pick(['dollar', 'display', 'paren', 'bracket', 'key', 'plain']);
    if (kind === 'dollar') return `$${expr}$`;
    if (kind === 'display') return `$$${expr}$$`;
    if (kind === 'paren') return `\\(${expr}\\)`;
    if (kind === 'bracket') return `\\[${expr}\\]`;
    if (kind === 'key') return rng.subset(['A', 'B', 'C', 'D'], 1, 3).join(rng.pick([', ', '、', '']));
    return rng.cjkText(2, 8) + ' ' + rng.asciiWord(2, 6);
  }, (input) => {
    assert.equal(wrapBareLatexAnswer(input), input);
    assert.equal(wrapBareLatexAnswer(wrapBareLatexAnswer(input)), input);
  });

  forAll('wrap-bare-latex-mixed-cjk', { runs: 200 }, (rng) => {
    const choice = rng.pick(choicePrefixes);
    const prefix = rng.pick(cjkPrefixes);
    const expr = rng.pick(bareExprs);
    const suffix = rng.pick(['', '。', '，且 x > 0。']);
    return { choice, input: `${choice}${prefix}${expr}${suffix}` };
  }, ({ choice, input }) => {
    const wrapped = wrapBareLatexAnswer(input);
    assert.ok(wrapped.includes('$'), `Expected bare LaTeX to be wrapped with $: ${wrapped}`);
    if (choice) assert.ok(wrapped.startsWith(choice), `Choice prefix ${choice} should stay unwrapped: ${wrapped}`);
    // Strip all $...$ segments and verify zero bare LaTeX commands remain outside math delimiters.
    const outsideMath = wrapped.replace(/\$[^$]*\$/g, '');
    assert.equal(/\\(?:frac|sqrt|lim|sum|pi)\b/.test(outsideMath), false, `Bare command leaked outside $: ${wrapped}`);
    assert.equal(wrapBareLatexAnswer(wrapped), wrapped, 'wrapBareLatexAnswer must be idempotent');
  });
});

// 4. SVG Figure Sanitization Fail-Closed & XSS/Emoji Immunity
test('Property 4: sanitizeSvgFigure strips scripts/events/gradients/emojis fail-closed, rejects invalid SVGs, and is idempotent', () => {
  const safePayloads = ['<rect width="40" height="20" fill="#1E3A5F"/>', '<path d="M0 0 L10 10" stroke="currentColor"/>', '<circle cx="10" cy="10" r="5"/>'];
  const hostilePayloads = [
    '<script>alert(1)</script>',
    '<foreignObject><div>evil</div></foreignObject>',
    '<linearGradient id="g"/>',
    '<radialGradient id="r"/>',
  ];
  const emojis = ['\u{1F600}', '\u{1F525}', '&#x1f600;'];

  forAll('svg-sanitize-xss-emoji', { runs: 200 }, (rng) => {
    const safe = rng.pick(safePayloads);
    const hostile = rng.pick(hostilePayloads);
    const emoji = rng.pick(emojis);
    const attrEvent = rng.pick(['onload=alert(1)', 'onclick="evil()"', '']);
    const hrefBad = rng.bool() ? ' href="javascript:alert(1)"' : '';
    const fillBad = rng.bool() ? ' fill="url(#g)"' : '';
    const svg = `<svg viewBox="0 0 100 100" ${attrEvent}>${safe}${hostile}<text${hrefBad}${fillBad}>Axis${emoji}</text></svg>`;
    return { id: 'fig_' + rng.asciiWord(2, 5) + emoji, svg, caption: 'Graph ' + emoji };
  }, ({ id, svg, caption }) => {
    const out = sanitizeSvgFigure(svg);
    assert.ok(typeof out === 'string' && out.startsWith('<svg') && out.endsWith('</svg>'));
    assert.equal(/<script|foreignObject|linearGradient|radialGradient|javascript:|url\(|on[a-z]+\s*=/i.test(out), false, out);
    assert.equal(EMOJI.test(out), false, out);
    assert.equal(sanitizeSvgFigure(out), out, 'sanitizeSvgFigure must be idempotent');
    const figMap = sanitizePaperFigures({ [id]: { svg, caption } });
    assert.ok(figMap);
    const cleanKey = Object.keys(figMap)[0];
    assert.equal(EMOJI.test(cleanKey), false);
    assert.equal(EMOJI.test(figMap[cleanKey].caption ?? ''), false);
  });

  forAll('svg-sanitize-invalid-rejects', { runs: 200 }, (rng) => {
    const kind = rng.pick(['no-viewbox', 'zero-vb', 'negative-vb', 'mismatch', 'iframe', 'self-closing-root']);
    if (kind === 'no-viewbox') return '<svg width="100" height="100"><rect width="10" height="10"/></svg>';
    if (kind === 'zero-vb') return `<svg viewBox="0 0 ${rng.pick([0, '0'])} 100"><rect width="10" height="10"/></svg>`;
    if (kind === 'negative-vb') return `<svg viewBox="0 0 -10 ${rng.int(10, 50)}"><rect width="10" height="10"/></svg>`;
    if (kind === 'mismatch') return '<svg viewBox="0 0 10 10"><g></rect></svg>';
    if (kind === 'iframe') return '<svg viewBox="0 0 10 10"><iframe src="https://evil.test"/></svg>';
    return '<svg viewBox="0 0 10 10"/>';
  }, (badSvg) => {
    assert.equal(sanitizeSvgFigure(badSvg), undefined);
  });
});

// 5. Choice Answer Normalization
test('Property 5: normalizeAntigravityAnswer normalizes single/multi/combined choices uniformly', () => {
  const ALL_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];
  forAll('choice-answer-normalize', { runs: 200 }, (rng) => {
    const optCount = rng.int(3, 6);
    const keys = ALL_KEYS.slice(0, optCount);
    const options = keys.map((k) => ({ key: k, text: 'Option ' + k }));
    const mode = rng.pick(['single', 'multi-concat', 'multi-delim', 'multi-array', 'combined-key']);
    if (mode === 'single') {
      const target = rng.pick(keys);
      const wrap = rng.pick([
        target.toLowerCase(),
        ` ${target}. `,
        `（${target.toLowerCase()}）`,
        `(${target})`,
        `${target}、`,
      ]);
      return { mode, options, input: wrap, type: 'single-choice', expected: target };
    }
    if (mode === 'combined-key') {
      const combinedOptions = [...options, { key: 'AB', text: 'Combined' }];
      const wrap = rng.pick(['AB', ' ab ', 'AB.']);
      return { mode, options: combinedOptions, input: wrap, type: 'multiple-choice', expected: 'AB' };
    }
    const chosen = keys.filter((_, idx) => idx === 0 || idx === optCount - 1 || rng.bool(0.45));
    const expected = chosen.length >= 2 ? chosen : keys.slice(0, 2);
    if (mode === 'multi-concat') {
      const s = rng.bool() ? expected.join('').toLowerCase() : expected.join('');
      return { mode, options, input: ` ${s} `, type: 'multiple-choice', expected };
    }
    if (mode === 'multi-delim') {
      const sep = rng.pick([', ', '、', ' ', '，']);
      return { mode, options, input: expected.map((k) => (rng.bool() ? k.toLowerCase() : k)).join(sep), type: 'multiple-choice', expected };
    }
    return {
      mode,
      options,
      input: expected.map((k) => rng.pick([k.toLowerCase() + '.', k + '）', `(${k})`])),
      type: 'multiple-choice',
      expected,
    };
  }, ({ options, input, type, expected }) => {
    assert.deepEqual(normalizeAntigravityAnswer(input, { type, options }), expected);
  });
});

// 6. Batch Merging, Passage Longest-Wins, Sequential Renumbering & Appendix Answer Replacement
test('Property 6: mergeAntigravityBatchObjects merges sequentially, picks longest passage, resolves answerKey, strips emoji, and is idempotent', () => {
  const EMOJIS = ['\u{1F600}', '\u{1F680}', '\u{1F4DA}'];
  forAll('merge-batches-properties', { runs: 120 }, (rng) => {
    const batchCount = rng.int(1, 4);
    const title = rng.cjkText(3, 8) + rng.pick(EMOJIS);
    const sharedContents = rng.array(() => 'Passage ' + rng.asciiWord(4, 24) + ' ' + rng.pick(EMOJIS), batchCount, batchCount);
    let qSeq = 1;
    const batches = [];
    const expectedPassages = new Map();
    const expectedUpdates = new Map();
    const sharedIds = ['p_shared', 'p_two'];

    for (let b = 0; b < batchCount; b++) {
      const qCount = rng.int(1, 3);
      const questions = [];
      const answerKey = [];
      const passages = {};
      for (const pid of sharedIds) {
        if (rng.bool(0.75)) {
          const text = 'Content_' + rng.asciiWord(rng.int(2, 18), 22) + (b === 0 ? EMOJIS[0] : '');
          passages[pid] = { title: 'Title ' + pid + EMOJIS[1], content: text };
          const cleanedLen = text.replace(EMOJI, '').trim().length;
          const prev = expectedPassages.get(pid);
          if (!prev || cleanedLen > prev.length) expectedPassages.set(pid, text.replace(EMOJI, '').trim());
        }
      }
      if (sharedIds.length && Object.keys(passages).length === 0) {
        const text = sharedContents[b];
        passages.p_shared = text;
        const cleaned = text.replace(EMOJI, '').trim();
        const prev = expectedPassages.get('p_shared');
        if (!prev || cleaned.length > prev.length) expectedPassages.set('p_shared', cleaned);
      }

      for (let k = 0; k < qCount; k++) {
        const srcNum = String(qSeq++);
        const isChoice = rng.bool();
        const unconfirmed = rng.bool(0.6);
        const newAns = isChoice ? 'B' : '\\frac{1}{2}';
        const opts = isChoice ? [{ key: 'A', text: 'Alpha' }, { key: 'B', text: 'Beta' }] : undefined;
        questions.push({
          sourceNumber: srcNum,
          type: isChoice ? 'single-choice' : 'fill-blank',
          question: `Question ${srcNum}` + (isChoice ? '' : ' ____') + EMOJIS[0],
          options: opts,
          correctAnswer: isChoice ? 'A' : 'old',
          answerUnconfirmed: unconfirmed,
          points: rng.int(2, 5),
        });
        if (unconfirmed && rng.bool(0.8)) {
          answerKey.push({ number: srcNum, answer: isChoice ? 'b.' : newAns, explanation: '【结论】Verified' + EMOJIS[2] });
          expectedUpdates.set(srcNum, { answer: isChoice ? 'B' : '$\\frac{1}{2}$' });
        }
      }
      batches.push({ ...(b === 0 ? { title } : {}), passages, questions, answerKey });
    }
    return { batches, totalQuestions: qSeq - 1, expectedPassages, expectedUpdates };
  }, ({ batches, totalQuestions, expectedPassages, expectedUpdates }) => {
    const merged = mergeAntigravityBatchObjects(batches);
    assert.equal(merged.questions.length, totalQuestions);
    assert.equal(EMOJI.test(merged.title), false);
    for (let i = 0; i < merged.questions.length; i++) {
      const q = merged.questions[i];
      assert.equal(q.id, i + 1);
      assert.equal(EMOJI.test(q.question), false);
      const upd = q.sourceNumber && expectedUpdates.get(q.sourceNumber);
      if (upd) {
        assert.equal(q.answerUnconfirmed, undefined);
        assert.equal(q.answerFromSource, true);
        assert.deepEqual(q.correctAnswer, upd.answer);
      }
    }
    for (const [pid, longest] of expectedPassages) {
      const stored = merged.passages[pid];
      const storedContent = typeof stored === 'string' ? stored : stored.content;
      assert.equal(storedContent, longest);
      assert.equal(EMOJI.test(storedContent), false);
    }
    const renorm = normalizeAntigravityPaper(merged);
    assert.deepEqual(normalizeAntigravityPaper(renorm), renorm);
    const stripped = {
      ...merged,
      questions: merged.questions.map(({ answerFromSource: _ignored, ...rest }) => rest),
    };
    assert.deepEqual(renorm, stripped);
  });
});

// 7. Standalone HTML XSS Escaping, Structured Explanations & Fill-Blank/Unconfirmed Integrity
test('Property 7: generateStandaloneTestHtml escapes XSS, renders structured explanations, removes emoji, and embeds valid manifest', () => {
  const XSS_STRINGS = [
    '<img src=x onerror=alert(1)>',
    '</script><script>pwn()</script>',
    'A & B "quoted" \'single\'',
  ];
  forAll('standalone-html-safety', { runs: 80 }, (rng) => {
    const xss = rng.pick(XSS_STRINGS);
    const count = rng.int(1, 4);
    const questions = Array.from({ length: count }, (_, idx) => {
      const isFill = idx === 0 || rng.bool(0.4);
      const unconfirmed = rng.bool();
      const explanationObj = { 主旨: '解析 ' + xss, 步骤: ['一 ' + rng.asciiWord(2, 5), { 细节: rng.cjkText(2, 5) }] };
      assert.equal(stringifyRenderableText(explanationObj).includes('[object Object]'), false);
      return {
        id: idx + 1,
        section: 'Section ' + (idx + 1),
        type: isFill ? 'fill-blank' : 'single-choice',
        question: (isFill ? `填空 ____ ` : `Choose `) + xss + ' \u{1F600}',
        options: isFill ? undefined : [{ key: 'A', text: 'Choice ' + xss }, { key: 'B', text: 'Safe' }],
        correctAnswer: isFill ? 'ans' : 'A',
        answerUnconfirmed: unconfirmed,
        points: rng.int(2, 10),
        explanation: stringifyRenderableText(explanationObj) + '\u{1F600}',
      };
    });
    return {
      paper: {
        id: 'prop-' + rng.asciiWord(3, 6),
        title: rng.cjkText(3, 8) + ' 试卷',
        subject: 'Math',
        grade: 'University',
        durationMinutes: 60,
        totalPoints: questions.reduce((s, q) => s + q.points, 0),
        description: 'Desc ' + xss,
        questions,
      },
      fillIds: questions.filter((q) => q.type === 'fill-blank').map((q) => q.id),
      unconfirmedIds: questions.filter((q) => q.answerUnconfirmed).map((q) => q.id),
    };
  }, ({ paper, fillIds, unconfirmedIds }) => {
    const html = generateStandaloneTestHtml(paper);
    assert.equal(html.includes('[object Object]'), false);
    assert.equal(html.includes('<script>pwn()</script>'), false);
    assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
    // Template literals intentionally emit a helper regex literal, so inspect only rendered article markup.
    const articleSlice = html.slice(html.indexOf('<main'), html.indexOf('<script id="tpaper-data"'));
    assert.equal(EMOJI.test(articleSlice), false, 'Emoji leaked into rendered HTML body');
    const embeddedMatch = html.match(/id="tpaper-data" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(embeddedMatch);
    const parsed = JSON.parse(embeddedMatch[1]);
    assert.equal(parsed.questions.length, paper.questions.length);
    for (const id of unconfirmedIds) {
      assert.equal(parsed.questions.find((q) => q.id === id).answerUnconfirmed, true);
    }
    for (const id of fillIds) {
      assert.match(html, new RegExp(`id="input-${id}"[^>]*fill-blank-field|fill-blank-field[^>]*id="input-${id}"`));
    }
  });
});

// 8. English Scan Deduplication & Listening Transcript Grounding
test('Property 8: reconcileEnglishSource deduplicates duplicates by highest rank, grounds listening transcripts, and is idempotent', () => {
  forAll('english-reconcile', { runs: 120 }, (rng) => {
    const listenStart = 1;
    const listenEnd = rng.int(2, 3);
    const dupSourceNum = String(listenStart);
    const dupCount = rng.int(2, 4);
    const duplicates = Array.from({ length: dupCount }, (_, idx) => {
      const optCount = idx === 0 ? 4 : rng.int(0, 3);
      return {
        id: idx + 1,
        section: rng.pick(['听力', '第1部分']),
        sourceNumber: dupSourceNum,
        type: 'single-choice',
        question: 'What did the speaker mean?',
        options: Array.from({ length: optCount }, (__, k) => ({ key: String.fromCharCode(65 + k), text: 'Opt' })),
        correctAnswer: 'A',
        answerFromSource: idx === 0,
        points: 1.5,
      };
    });
    const extraListening = [];
    for (let qn = listenStart + 1; qn <= listenEnd; qn++) {
      extraListening.push({
        id: duplicates.length + qn,
        section: 'Section A',
        sourceNumber: String(qn),
        type: 'single-choice',
        question: `Question ${qn}`,
        options: [{ key: 'A', text: 'One' }, { key: 'B', text: 'Two' }, { key: 'C', text: 'Three' }],
        correctAnswer: 'B',
        points: 1.5,
      });
    }
    const readingQ = {
      id: 99,
      section: '阅读理解',
      sourceNumber: '21',
      type: 'single-choice',
      question: 'Reading question 21',
      options: [{ key: 'A', text: 'R1' }, { key: 'B', text: 'R2' }],
      correctAnswer: 'A',
      points: 1,
    };
    const paper = {
      id: 'eng-' + rng.asciiWord(2, 5),
      title: '高三英语模拟卷',
      subject: '英语',
      grade: '高三',
      durationMinutes: 120,
      totalPoints: 150,
      passages: { 'listening-1': { id: 'listening-1', content: 'W: Hello. M: Hi there.' } },
      questions: rng.shuffle([...duplicates, ...extraListening, readingQ]),
    };
    const source = `听第1段材料，回答第${listenStart}至${listenEnd}题。\n阅读理解每小题2.5分。`;
    return { paper, source, listenEnd };
  }, ({ paper, source, listenEnd }) => {
    reconcileEnglishSource(paper, source);
    assert.equal(hasOverlappingEnglishQuestions(paper), false);
    assert.deepEqual(paper.questions.map((q) => q.id), paper.questions.map((_, i) => i + 1));
    for (let qn = 1; qn <= listenEnd; qn++) {
      const matches = paper.questions.filter((q) => q.sourceNumber === String(qn));
      assert.equal(matches.length, 1);
      assert.equal(matches[0].passageId, 'listening-1');
      assert.equal(matches[0].section, '听力');
      if (qn === 1) assert.equal(matches[0].options.length, 4, 'Highest-ranked duplicate must survive');
    }
    const reading = paper.questions.find((q) => q.sourceNumber === '21');
    assert.equal(reading.points, 2.5);
    const snapshot = structuredClone(paper.questions);
    reconcileEnglishSource(paper, source);
    assert.deepEqual(paper.questions, snapshot, 'reconcileEnglishSource must be idempotent');
  });
});

// 9. Shanghai Check-In Streak Algebraic Invariants
const DAY_MS = 86_400_000;
function oracleStreak(dates, todayDate) {
  const uniquePastOrToday = new Set(dates.filter((d) => d <= todayDate));
  let cur = Date.parse(todayDate);
  if (!uniquePastOrToday.has(todayDate)) {
    const yesterday = new Date(cur - DAY_MS).toISOString().slice(0, 10);
    if (!uniquePastOrToday.has(yesterday)) return 0;
    cur = cur - DAY_MS;
  }
  let count = 0;
  while (uniquePastOrToday.has(new Date(cur).toISOString().slice(0, 10))) {
    count++;
    cur -= DAY_MS;
  }
  return count;
}

test('Property 9: summarizeCheckins satisfies streak bounds, oracle equality, future-date immunity, and order/duplicate invariance', () => {
  const ANCHORS = ['2024-03-01', '2025-03-01', '2026-01-01', '2026-12-05', '2026-07-01'];
  forAll('checkin-streak-invariants', { runs: 250 }, (rng) => {
    const todayDate = rng.pick(ANCHORS);
    const todayMs = Date.parse(todayDate);
    const rawDates = rng.array(() => {
      const delta = rng.int(-30, 5);
      return new Date(todayMs + delta * DAY_MS).toISOString().slice(0, 10);
    }, 0, 25);
    const shuffledDuped = rng.shuffle([...rawDates, ...(rawDates.length ? [rng.pick(rawDates)] : [])]);
    const extraFuture = rng.array(() => new Date(todayMs + rng.int(1, 20) * DAY_MS).toISOString().slice(0, 10), 1, 4);
    return { todayDate, rawDates, shuffledDuped, withFuture: [...rawDates, ...extraFuture] };
  }, ({ todayDate, rawDates, shuffledDuped, withFuture }) => {
    const res = summarizeCheckins(rawDates, todayDate);
    const uniquePast = new Set(rawDates.filter((d) => d <= todayDate));
    assert.ok(res.streak >= 0 && res.streak <= res.longestStreak);
    assert.ok(res.longestStreak <= uniquePast.size);
    assert.equal(res.checkedInToday, uniquePast.has(todayDate));
    assert.equal(res.streak, oracleStreak(rawDates, todayDate));
    assert.deepEqual(summarizeCheckins(shuffledDuped, todayDate), res, 'Order/duplicate invariance violated');
    assert.deepEqual(summarizeCheckins(withFuture, todayDate), res, 'Future dates must not alter checkin summary');
    assert.equal(res.weekHistory.length, 7);
    assert.equal(res.weekHistory[6].date, todayDate);
    for (let i = 0; i < 7; i++) {
      assert.equal(res.weekHistory[i].checked, uniquePast.has(res.weekHistory[i].date));
      if (i > 0) {
        assert.equal(Date.parse(res.weekHistory[i].date) - Date.parse(res.weekHistory[i - 1].date), DAY_MS);
      }
    }
  });
});

// 10. Admin Allowlist Normalization & Mock Exam Option Validation
test('Property 10: isAdminEmail normalizes case/whitespace without substring leaks, and parseUploadMode/parseMockConfig validate inputs fail-closed', () => {
  forAll('admin-allowlist-properties', { runs: 200 }, (rng) => {
    const domains = ['tpaper.test', 'example.org', 'edu.cn'];
    const emails = rng.array(() => `${rng.asciiWord(3, 8)}@${rng.pick(domains)}`, 1, 5);
    const mixedAllowlist = emails
      .map((e) => `${' '.repeat(rng.int(0, 2))}${rng.bool() ? e.toUpperCase() : e}${' '.repeat(rng.int(0, 2))}`)
      .join(',');
    const target = rng.pick(emails);
    const weirdTarget = `${rng.bool() ? ' ' : ''}${target.toUpperCase()}${rng.bool() ? ' ' : ''}`;
    const substringAttack = target.slice(1);
    return { mixedAllowlist, weirdTarget, substringAttack };
  }, ({ mixedAllowlist, weirdTarget, substringAttack }) => {
    const prev = process.env.ADMIN_EMAILS;
    process.env.ADMIN_EMAILS = mixedAllowlist;
    try {
      assert.equal(isAdminEmail(weirdTarget), true);
      assert.equal(isAdminEmail(''), false);
      assert.equal(isAdminEmail('   '), false);
      assert.equal(isAdminEmail(null), false);
      assert.equal(isAdminEmail(undefined), false);
      assert.equal(isAdminEmail(substringAttack), false);
    } finally {
      if (prev === undefined) delete process.env.ADMIN_EMAILS;
      else process.env.ADMIN_EMAILS = prev;
    }
  });

  forAll('mock-options-validation', { runs: 200 }, (rng) => {
    const mode = rng.pick(['mock-material', 'mock-paper']);
    const difficulty = rng.pick(['easy', 'standard', 'hard']);
    const scale = rng.pick(['match', 'material', 'custom']);
    const customQuestionCount = rng.bool(0.5) ? rng.int(1, 50) : undefined;
    const longCustomSpec = '  ' + rng.asciiWord(2, 10) + ' ' + 'b'.repeat(rng.int(0, 350)) + '  ';
    const longNote = '  ' + rng.asciiWord(1, 8) + ' ' + 'a'.repeat(rng.int(0, 350)) + '  ';
    const rawIds = rng.array(() => rng.int(1, 30), 1, 8);
    const invalidKind = rng.pick([
      'bad-diff', 'bad-scale', 'bad-count-zero', 'bad-count-high', 'bad-count-float',
      'bad-spec', 'bad-id-zero', 'bad-id-float', 'bad-note', 'array-json', 'bad-json',
    ]);
    return { mode, difficulty, scale, customQuestionCount, longCustomSpec, longNote, rawIds, invalidKind, asString: rng.bool() };
  }, ({ mode, difficulty, scale, customQuestionCount, longCustomSpec, longNote, rawIds, invalidKind, asString }) => {
    assert.equal(parseUploadMode(undefined), 'transcribe');
    assert.equal(parseUploadMode(null), 'transcribe');
    assert.equal(parseUploadMode(''), 'transcribe');
    assert.equal(parseUploadMode(mode), mode);
    assert.throws(() => parseUploadMode(mode + '-invalid'));

    const payload = {
      difficulty,
      scale,
      ...(customQuestionCount !== undefined ? { customQuestionCount } : {}),
      customSpec: longCustomSpec,
      focusNote: longNote,
      wrongQuestionIds: rawIds,
    };
    const parsed = parseMockConfig(asString ? JSON.stringify(payload) : payload, mode);
    assert.equal(parsed.mode, mode);
    assert.equal(parsed.difficulty, difficulty);
    assert.equal(parsed.scale, scale);
    assert.equal(parsed.customQuestionCount, customQuestionCount);
    assert.ok(parsed.customSpec && parsed.customSpec.length <= 300);
    assert.ok(parsed.focusNote && parsed.focusNote.length <= 300);
    assert.deepEqual(parsed.wrongQuestionIds, [...new Set(rawIds)]);

    let badInput;
    if (invalidKind === 'bad-diff') badInput = { difficulty: 'extreme' };
    else if (invalidKind === 'bad-scale') badInput = { scale: 'huge' };
    else if (invalidKind === 'bad-count-zero') badInput = { customQuestionCount: 0 };
    else if (invalidKind === 'bad-count-high') badInput = { customQuestionCount: 51 };
    else if (invalidKind === 'bad-count-float') badInput = { customQuestionCount: 12.5 };
    else if (invalidKind === 'bad-spec') badInput = { customSpec: 42 };
    else if (invalidKind === 'bad-id-zero') badInput = { wrongQuestionIds: [1, 0] };
    else if (invalidKind === 'bad-id-float') badInput = { wrongQuestionIds: [1.5] };
    else if (invalidKind === 'bad-note') badInput = { focusNote: 42 };
    else if (invalidKind === 'array-json') badInput = '[1,2,3]';
    else badInput = '{not valid json';
    assert.throws(() => parseMockConfig(badInput, mode));
  });
});

// 11. OTA Path Safety / Manifest Hashes & Chunked Upload Out-of-Order UTF-8 Reassembly
test('Property 11a: OTA subpath resolution blocks traversals and release validators/hashes satisfy strict format invariants', () => {
  const baseDir = path.resolve('/tmp/tpaper-ota-prop-base');
  forAll('ota-security-invariants', { runs: 200 }, (rng) => {
    const safeSeg = rng.array(() => rng.asciiWord(2, 8), 1, 3).join('/');
    const badPath = rng.pick([
      '../secret.txt',
      `${safeSeg}/../../../../etc/passwd`,
      '/etc/passwd',
      `${safeSeg}\0.js`,
      '',
      '..',
    ]);
    const badVersion = rng.pick(['.', '..', 'a/b', 'a\\b', '1.0 0', 'v'.repeat(65), '']);
    const goodVersion = `${rng.int(1, 9)}.${rng.int(0, 9)}.${rng.int(0, 99)}`;
    const bytes = Buffer.from(rng.cjkText(1, 20) + rng.asciiWord(1, 20));
    return { safeSeg, badPath, badVersion, goodVersion, bytes };
  }, ({ safeSeg, badPath, badVersion, goodVersion, bytes }) => {
    const safeResolved = resolveSafeSubpath(baseDir, safeSeg);
    assert.ok(safeResolved && safeResolved.startsWith(baseDir + path.sep));
    assert.equal(resolveSafeSubpath(baseDir, badPath), null);
    assert.equal(isValidRuntimeVersion(goodVersion), true);
    assert.equal(isValidRuntimeVersion(badVersion), false);
    assert.equal(isValidReleaseId(String(Math.abs(bytes[0]) + 1)), true);
    assert.equal(isValidReleaseId('12abc'), false);
    assert.equal(isValidReleaseId(''), false);
    const b64 = sha256Base64Url(bytes);
    assert.equal(b64.length, 43);
    assert.equal(/[+/=]/.test(b64), false);
    const uuid = sha256ToUuid(sha256Hex(bytes));
    assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});

test('Property 11b: chunked upload rejects traversal IDs and reassembles shuffled split multi-byte UTF-8 with overwrites losslessly', async (t) => {
  const originalCwd = process.cwd();
  const jobDir = mkdtempSync(path.join(tmpdir(), 'tpaper-pbt-jobs-'));
  process.chdir(jobDir);
  after(() => {
    process.chdir(originalCwd);
    rmSync(jobDir, { recursive: true, force: true });
  });

  const orchestrator = require('../lib/agent/orchestrator.ts');
  const { POST: chunkPost } = require('../app/api/papers/upload/chunk/route.ts');
  const { POST: completePost } = require('../app/api/papers/upload/complete/route.ts');
  t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});

  const callJson = (fn, pathName, body) => fn(new Request(`http://localhost/api/papers/upload/${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));

  await forAllAsync('chunked-upload-utf8-reassembly', { runs: 30 }, (rng) => {
    const uploadId = `pbt-${rng.asciiWord(4, 8)}-${rng.int(1000, 9999)}`;
    const content = `试卷:${rng.cjkText(6, 20)} $x^2 + y^2$ \u{1F600} ${rng.asciiWord(5, 15)}`;
    const raw = Buffer.from(content, 'utf8');
    // Pick sorted split points including byte boundaries right inside multi-byte UTF-8 chars!
    const cuts = new Set();
    const partCount = rng.int(2, Math.min(6, raw.length));
    while (cuts.size < partCount - 1) cuts.add(rng.int(1, raw.length - 1));
    const points = [0, ...[...cuts].sort((a, b) => a - b), raw.length];
    const parts = [];
    for (let i = 0; i < points.length - 1; i++) {
      parts.push({ index: i, bytes: raw.subarray(points[i], points[i + 1]) });
    }
    const order = rng.shuffle(parts);
    const overwriteIdx = rng.int(0, parts.length - 1);
    const badId = rng.pick(['../escape', 'foo/bar', 'a\\b', 'bad id!']);
    return { uploadId, content, parts, order, overwriteIdx, badId };
  }, async ({ uploadId, content, parts, order, overwriteIdx, badId }) => {
    const chunkDir = path.join(tmpdir(), 'tpaper-chunks', uploadId);
    try {
      assert.equal((await callJson(chunkPost, 'chunk', {
        uploadId: badId, chunkIndex: 0, totalChunks: 1, dataBase64: Buffer.from('x').toString('base64'),
      })).status, 400);
      assert.equal((await callJson(completePost, 'complete', {
        uploadId: badId, totalChunks: 1, fileName: 'paper.md',
      })).status, 400);

      // Write stale longer bytes on overwriteIdx first, then overwrite with real bytes.
      const longerGarbage = Buffer.alloc(parts[overwriteIdx].bytes.length + 17, 0x41);
      assert.equal((await callJson(chunkPost, 'chunk', {
        uploadId,
        chunkIndex: overwriteIdx,
        totalChunks: parts.length,
        dataBase64: longerGarbage.toString('base64'),
      })).status, 200);

      for (const part of order) {
        const res = await callJson(chunkPost, 'chunk', {
          uploadId,
          chunkIndex: part.index,
          totalChunks: parts.length,
          dataBase64: part.bytes.toString('base64'),
        });
        assert.equal(res.status, 200);
      }

      const completeRes = await callJson(completePost, 'complete', {
        uploadId,
        totalChunks: parts.length,
        fileName: 'paper.md',
        force: true,
      });
      assert.equal(completeRes.status, 200);
      const receipt = await completeRes.json();
      assert.equal(orchestrator.getJob(receipt.jobId).rawContent, content);
      await new Promise(setImmediate);
    } finally {
      rmSync(chunkDir, { recursive: true, force: true });
    }
  });
});
