import { buildStandaloneStyles } from './html-assets/styles';
import { buildStandaloneClientScript } from './html-assets/client-script';
import type { Question, SamplePaper } from './sample-papers';
import { EMOJI, withoutEmoji } from './emoji';
import {
  canUseTwoColumnOptions, cleanPassageReference, EXPLANATION_HEADING, formatExplanationParagraphs, MARKDOWN_CODE, sanitizeLatexString,
  sanitizePaperFigures, sanitizePassages, sanitizePassageHighlights, sanitizeStudyAnnotations, visibleOptionTextLength,
} from './agent/latex-sanitize';

export { withoutEmoji } from './emoji';

export function stringifyRenderableText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(stringifyRenderableText).join('、');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}：${stringifyRenderableText(item)}`)
      .join('\n');
  }
  return String(value);
}

function displayText(value: unknown): string {
  return escapeHtml(withoutEmoji(stringifyRenderableText(value)));
}

export function stringifyAnswerText(value: unknown): string {
  if (Array.isArray(value)) {
    const parts = value.map(stringifyRenderableText);
    return parts.join(parts.some((part) => part.length > 16 || /[\r\n]/.test(part)) ? '\n\n' : '、');
  }
  return stringifyRenderableText(value);
}

const ICON_PATHS = {
  book: '<path d="M12 7v14M3 4h4a5 5 0 0 1 5 4 5 5 0 0 1 5-4h4v13h-4a5 5 0 0 0-5 4 5 5 0 0 0-5-4H3z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
  pen: '<path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-4-4L5 15z"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18M12 3v18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  wrong: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

function icon(name: keyof typeof ICON_PATHS): string {
  return '<svg class="tp-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON_PATHS[name] + '</svg>';
}

function renderFigure(figures: SamplePaper['figures'], id?: string): string {
  if (!figures || !id || !Object.hasOwn(figures, id)) return '';
  const figure = figures[id];
  const svg = typeof figure === 'string' ? figure : figure.svg;
  const caption = typeof figure === 'string' ? '' : displayText(figure.caption);
  return '<figure class="figure-card"><button type="button" class="figure-zoom" aria-label="放大图示" aria-haspopup="dialog"><span class="figure-svg">' + svg + '</span></button>'
    + (caption ? '<figcaption class="figure-caption">' + caption + '</figcaption>' : '') + '</figure>';
}

function shouldUseTwoColumnOptions(q: Question): boolean {
  const opts = q.options;
  if (!opts || !canUseTwoColumnOptions(opts) || q.presentation?.optionColumns === 1) return false;
  return q.presentation?.optionColumns === 2 || (opts.length <= 4 && opts.every((opt) => visibleOptionTextLength(opt.text) <= 14));
}

function renderStudyAnnotations(annotations: Question['annotations']): string {
  const items = sanitizeStudyAnnotations(annotations);
  if (!items?.length) return '';
  return '<section class="tp-annotations" aria-label="关键思路与批注">' + items.map(({ color, label, text }) =>
    `<div class="tp-ann tp-ann--${color}"><span class="tp-ann-tag">${escapeHtml(label)}</span><div class="tp-ann-text tp-hand-note">${renderRichTextHtml(text)}</div></div>`
  ).join('') + '</section>';
}

function renderAnnotatedPassage(content: string, highlights: Question['passageHighlights']): string {
  if (!content || !highlights?.length) return '';
  const source = content.replace(/\r\n/g, '\n');
  const matches = (sanitizePassageHighlights(highlights) ?? []).flatMap((highlight) => {
    const quote = highlight.quote.replace(/\r\n/g, '\n');
    const start = source.indexOf(quote);
    return start < 0 ? [] : [{ ...highlight, start, end: start + quote.length }];
  }).sort((a, b) => a.start - b.start);
  if (!matches.length) return '';

  const fenced = [...source.matchAll(MARKDOWN_CODE)].flatMap((match) => match[1] === undefined
    ? [] : [{ start: match.index, end: match.index + match[0].length }]);
  const breaks = [...source.matchAll(/\n[ \t]*\n/g)].filter((match) => ![...matches, ...fenced].some(
    ({ start, end }) => start < match.index + match[0].length && end > match.index
  ));
  let paragraphStart = 0;
  const excerpts = [...breaks, { index: source.length, 0: '' }].map((boundary) => {
    const start = paragraphStart;
    const end = boundary.index;
    paragraphStart = end + boundary[0].length;
    const annotations = matches.filter((match) => match.start >= start && match.end <= end);
    if (!annotations.length) return '';
    const paragraph = source.slice(start, end);
    const lineStarts = [start, ...[...paragraph.matchAll(/\n/g)].map((line) => start + line.index + 1)];
    const preformatted = /(?:^[ \t]*```|^[ \t]*<\/?[A-Za-z][^\n]*>)/m.test(paragraph);
    const windows: Array<{ start: number; end: number }> = [];
    for (const highlight of annotations) {
      const first = lineStarts.findLastIndex((position) => position <= highlight.start);
      const last = lineStarts.findLastIndex((position) => position < highlight.end);
      const from = lineStarts.length > 10 ? lineStarts[Math.max(0, first - 2)] : start;
      const to = lineStarts.length > 10 ? (lineStarts[last + 3] ?? end) : end;
      const previous = windows.at(-1);
      if (previous && from <= previous.end) previous.end = Math.max(previous.end, to);
      else windows.push({ start: from, end: to });
    }
    const renderPart = preformatted ? displayText : renderRichTextHtml;
    const marked = windows.map((window) => {
      let cursor = window.start;
      let result = '';
      for (const highlight of annotations) {
        if (highlight.start >= window.end || highlight.end <= cursor) continue;
        result += renderPart(source.slice(cursor, Math.max(cursor, highlight.start)));
        result += `<mark class="tp-hl tp-hl--${highlight.color}">${renderPart(source.slice(Math.max(cursor, highlight.start), highlight.end))}</mark>`;
        cursor = highlight.end;
      }
      return result + renderPart(source.slice(cursor, window.end));
    }).join('...\n');
    const notes = annotations.map(({ color, note, tag }) =>
      `<div class="passage-note"><span class="tp-note-dot tp-hl--${color}" aria-hidden="true"></span>${tag ? `<span class="tp-note-tag">${escapeHtml(tag)}</span>` : ''}${renderRichTextHtml(note, 'passage-note')}</div>`
    ).join('');
    return `<div class="passage-excerpt">${preformatted ? codeCard(marked) : `<div class="passage-excerpt-text">${marked}</div>`}${notes}</div>`;
  }).join('');
  return excerpts ? `<section class="passage-annotated"><h3>原文定位与手写批注</h3>${excerpts}</section>` : '';
}

function escapeHtml(value: unknown): string {
  return stringifyRenderableText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJson(value: unknown): string {
  return withoutEmoji(JSON.stringify(value)).replace(/</g, '\\u003c');
}

function escapeJsString(value: unknown): string {
  return escapeJson(stringifyRenderableText(value));
}

// Embedded from public/brand/tp-logo-inline.txt for browser and offline exports.
const DEFAULT_LOGO_SRC = 'data:image/png;base64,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';

const BLANK_SLOT = '<span class="blank-slot" aria-label="填空位置"></span>';
const XAML_LINES = /(?:^[ \t]*<\/?[A-Za-z][^\n]*>(?:\r?\n|$)){2,}/gm;

function codeCard(escapedCode: string): string {
  return '<div class="tp-code-wrap"><pre class="tp-code-block" tabindex="0"><code>' + escapedCode + '</code></pre></div>';
}

export function renderRichTextHtml(value: unknown, fallbackType?: string): string {
  let text = sanitizeLatexString(withoutEmoji(stringifyRenderableText(value)));
  if (fallbackType === 'explanation') text = formatExplanationParagraphs(text);
  let hasBlank = false;
  const prose = (part: string) => {
    const escaped = escapeHtml(part);
    if (fallbackType === 'explanation') return escaped.replace(EXPLANATION_HEADING, '<span class="tp-section-badge">$&</span>');
    if (fallbackType === 'passage') return part.split(new RegExp('(' + XAML_LINES.source + ')', 'gm'))
      .map((segment, index) => index % 2 ? codeCard(escapeHtml(segment.replace(/\r?\n$/, ''))) : escapeHtml(segment))
      .join('');
    if (fallbackType !== 'fill-blank') return escaped;

    // Keep each formula in one text node for KaTeX.
    return escaped.split(/((?<!\\)(?:\$\$?(?:\\[\s\S]|[^$\\])*\$\$?|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]))/g)
      .map((segment, index) => index % 2 ? segment : segment.replace(
        /_{2,}|＿{2,}|（\s*）|\(\s*\)|【\s*】|(?<=[\u4e00-\u9fff、，；：])\s+(?=[\u4e00-\u9fff])|(?<=[\u4e00-\u9fff])\s+(?=[。！？；：，、.!?])/g,
        () => { hasBlank = true; return BLANK_SLOT; }
      )).join('');
  };

  let result = '';
  let offset = 0;
  for (const match of text.matchAll(MARKDOWN_CODE)) {
    result += prose(text.slice(offset, match.index));
    result += match[1] !== undefined ? codeCard(escapeHtml(match[1])) : `<code class="tp-inline-code">${escapeHtml(match[2])}</code>`;
    offset = match.index + match[0].length;
  }
  result += prose(text.slice(offset));
  if (fallbackType === 'fill-blank' && !hasBlank) result = result.trimEnd() + ' ' + BLANK_SLOT;
  if (fallbackType === 'passage-note') {
    const tag = result.includes('<div') ? 'div' : 'span';
    return `<${tag} class="tp-hand-note">${result}</${tag}>`;
  }
  return result;
}

function hasTranslation(original?: string, translation?: string): boolean {
  return typeof translation === 'string' && Boolean(translation.trim()) && translation.trim() !== stringifyRenderableText(original).trim();
}

export interface StandaloneHtmlOptions {
  gradingEndpoint?: string;
  parentOrigin?: string;
  logoSrc?: string;
  useViewerBridge?: boolean;
}

/**
 * 生成完全自包含的交互式单文件 HTML 试卷产物（HTML Artifact）
 * 内置 KaTeX 公式渲染、响应式布局、大题与简答题适配、倒计时、即时评分、详细解析与 postMessage 通信支持。
 */
export function generateStandaloneTestHtml(paper: SamplePaper, options: StandaloneHtmlOptions = {}): string {
  const rawTitle = stringifyRenderableText(paper.title);
  if (rawTitle !== withoutEmoji(rawTitle)) {
    throw new Error('试卷标题包含 Emoji，请修改标题后重新生成');
  }
  const figures = sanitizePaperFigures(paper.figures);
  const passages = sanitizePassages(paper.passages);
  const hasBilingual = paper.questions.some(
    (q) => hasTranslation(q.question, q.questionZh) || q.options?.some((opt) => hasTranslation(opt.text, opt.textZh))
  );
  const safeJson = escapeJson({ ...paper, figures, passages, isBilingual: hasBilingual });
  const title = escapeHtml(rawTitle);
  const description = displayText(paper.description);
  const gradingEndpoint = escapeJson(options.gradingEndpoint || process.env.NEXT_PUBLIC_TPAPER_GRADE_ENDPOINT || '/api/papers/grade');
  const parentOrigin = escapeJson(options.parentOrigin || '');
  const logoSrc = escapeHtml(options.logoSrc || DEFAULT_LOGO_SRC);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — tpaper 交互式试卷</title>
  <!-- KaTeX 公式库与平滑回退 -->
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css" crossorigin="anonymous">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.js" crossorigin="anonymous"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/contrib/auto-render.min.js" crossorigin="anonymous" onload="triggerKaTeX()"></script>
  <style>
${buildStandaloneStyles(hasBilingual)}
  </style>
</head>
<body${hasBilingual ? ' data-lang="bi" data-bilingual="true"' : ''}>
  <header class="header" id="paperHeader">
    <div class="header-inner">
      <button type="button" id="backPortal" aria-label="返回试卷门户" onclick="showPortal()">${icon('left')}</button>
      <img class="tp-logo" src="${logoSrc}" alt="TP">
      <span class="header-title">${title}</span>
      <div class="modes" role="group" aria-label="答题模式">
        <button type="button" id="practiceMode" aria-pressed="true" onclick="setMode('practice')">刷题</button>
        <button type="button" id="examMode" aria-pressed="false" onclick="setMode('exam')">模拟考</button>
      </div>
      ${hasBilingual ? `
        <div class="modes lang-modes" role="group" aria-label="显示语言">
          <button type="button" id="langEn" aria-pressed="false" onclick="setLang('en')">EN</button>
          <button type="button" id="langZh" aria-pressed="false" onclick="setLang('zh')">中文</button>
          <button type="button" id="langBi" aria-pressed="true" onclick="setLang('bi')">双语</button>
        </div>
      ` : ''}
      <div class="timer-badge" id="timerBadge" hidden>${icon('clock')} <span id="timerText">00:00</span></div>
      <button type="button" class="primary" id="submitBtn" onclick="submitTest()" hidden>交卷</button>
      <button type="button" class="desktop-drawer-button" aria-controls="questionDrawer" aria-expanded="false" onclick="toggleDrawer(this)">${icon('grid')} 答题卡</button>
    </div>
    <div class="progress" id="paperProgress" role="progressbar" aria-label="作答进度" aria-valuenow="0"><span></span></div>
  </header>

  <main class="main-container">
    <section class="paper-intro surface" id="portal" aria-labelledby="paperTitle">
      <h1 id="paperTitle">${title}</h1>
      ${description ? `<p class="intro-description">${description}</p>` : ''}
      <div class="intro-meta">
        <span>${icon('book')}${displayText(paper.subject)}</span>
        <span>${Number(paper.totalPoints)} 分</span>
        <span>${icon('clock')}${Number(paper.durationMinutes)} 分钟</span>
      </div>
      <dl class="stats">
        <div><dt>已答题数</dt><dd id="answeredStat">0 / ${paper.questions.length}</dd></div>
        <div><dt>正确率</dt><dd id="accuracyStat">—</dd></div>
        <div><dt>错题数</dt><dd id="wrongStat">0</dd></div>
      </dl>
      <div class="progress" aria-hidden="true"><span></span></div>
      <div class="portal-actions">
        <button type="button" class="primary" id="startQuestions" onclick="startQuestions()">开始刷题</button>
        <button type="button" id="reviewWrong" onclick="reviewWrong()">${icon('wrong')} 错题回顾</button>
        <button type="button" aria-controls="questionDrawer" aria-expanded="false" onclick="toggleDrawer(this)">${icon('grid')} 试题总览</button>
      </div>
    </section>

    <div class="workspace" id="workspace">
      <div class="question-area" id="questionArea">
        <section class="surface score-banner" id="scoreBanner" tabindex="-1" hidden>
          <h2>模拟考成绩</h2>
          <div class="score-value" id="scoreDisplay"></div>
          <p id="scoreSummary"></p>
        </section>
        <div class="surface" id="emptyFilter" hidden>当前没有错题。</div>
        <form id="testForm" onsubmit="return false">
          ${paper.questions.map((q, idx) => {
            const id = Number(q.id);
            const isChoice = (q.type === 'single-choice' || q.type === 'multiple-choice') && q.options;
            const passageId = q.passageId ? withoutEmoji(q.passageId).trim() : '';
            const passage = passages && Object.hasOwn(passages, passageId) ? passages[passageId] : undefined;
            const passageContent = (typeof passage === 'string' ? passage : passage?.content) ?? '';
            const passageTitle = typeof passage === 'object' ? passage.title : undefined;
            const code = typeof q.code === 'string' ? q.code : q.code?.body;
            const codeTrace = q.presentation?.layout === 'code-trace';
            const canGradePractice = (q.type === 'long-answer' || q.type === 'fill-blank') && !q.answerUnconfirmed;
            const answer = q.answerUnconfirmed ? '' : stringifyAnswerText(q.correctAnswer);
            const stacked = answer.length > 32 || /[\r\n]|```/.test(answer);
            return `
            <article class="q-card" id="card-${id}" aria-labelledby="prompt-${id}" tabindex="-1">
              <div class="q-header">
                <span class="q-number">第 ${idx + 1} 题</span>
                <span class="q-section">${displayText(q.section)} · ${Number(q.points)} 分</span>
                <div class="question-actions">
                  <button type="button" class="star" id="star-${id}" aria-label="收藏第 ${idx + 1} 题" aria-pressed="false" onclick="toggleStar(${id})">${icon('star')}</button>
                  <button type="button" id="draft-toggle-${id}" aria-expanded="false" aria-controls="draft-${id}" onclick="toggleDraft(${id})">${icon('pen')} 草稿</button>
                </div>
              </div>
              ${passageContent ? `<details class="passage-panel"${q.presentation?.layout === 'reading-split' ? ' open' : ''}><summary>阅读原文${passageTitle ? ' · ' + displayText(passageTitle) : ''}</summary><div class="passage-text">${renderRichTextHtml(passageContent, 'passage')}</div></details>` : ''}
              ${hasTranslation(q.question, q.questionZh) ? `
                <div class="q-text${q.type === 'fill-blank' ? ' fill-blank-question' : ''}" id="prompt-${id}">
                  <div class="lang-en">${renderRichTextHtml(cleanPassageReference(q.question, passageId), q.type)}</div>
                  <div class="lang-zh q-text-zh">${renderRichTextHtml(q.questionZh, q.type)}</div>
                </div>
              ` : `
                <div class="q-text${q.type === 'fill-blank' ? ' fill-blank-question' : ''}" id="prompt-${id}">${renderRichTextHtml(cleanPassageReference(q.question, passageId), q.type)}</div>
              `}
              ${code ? codeCard(displayText(code)) : ''}
              ${q.formula ? `<div class="formula-box">$$${displayText(q.formula)}$$</div>` : ''}
              ${renderFigure(figures, q.stemFigure)}
              ${isChoice ? `
                <div class="options-grid${shouldUseTwoColumnOptions(q) ? ' options-grid--2col' : ''}" role="${q.type === 'multiple-choice' ? 'group' : 'radiogroup'}" aria-label="第 ${idx + 1} 题选项">
                  ${q.options!.map(opt => `
                    <label class="option-label">
                      <input class="option-input" type="${q.type === 'multiple-choice' ? 'checkbox' : 'radio'}" name="q_${id}" value="${escapeHtml(escapeJsString(opt.key))}" onchange="handleSelect(${id}, ${escapeHtml(escapeJsString(opt.key))})">
                      <span class="option-key">${displayText(opt.key)}.</span>
                      ${hasTranslation(opt.text, opt.textZh) ? `
                        <div class="option-text">
                          <div class="lang-en">${renderRichTextHtml(opt.text)}</div>
                          <div class="lang-zh option-text-zh">${renderRichTextHtml(opt.textZh)}</div>
                        </div>
                      ` : `<div>${renderRichTextHtml(opt.text)}</div>`}
                    </label>
                  `).join('')}
                </div>
              ` : q.type === 'long-answer' ? `
                <textarea class="input-field textarea-field subjective-field${q.presentation?.layout === 'derivation' ? ' subjective-field--derivation' : ''}${codeTrace ? ' code-trace-field' : ''}"${codeTrace ? ' autocapitalize="off" spellcheck="false"' : ''} name="q_${id}" id="input-${id}" aria-label="第 ${idx + 1} 题答案" placeholder="${codeTrace ? '请输入代码或解题要点' : '请输入解题要点或推导'}" oninput="handleInput(${id}, this.value)"></textarea>
              ` : q.type === 'fill-blank' ? `
                <div class="fill-blank-answer-row">
                  <label class="fill-blank-label" for="input-${id}">答案</label>
                  <input type="text" class="input-field fill-blank-field" name="q_${id}" id="input-${id}" placeholder="填空题请输入答案" oninput="handleInput(${id}, this.value)">
                </div>
              ` : `
                <input type="text" class="input-field" name="q_${id}" id="input-${id}" aria-label="第 ${idx + 1} 题答案" oninput="handleInput(${id}, this.value)">
              `}
              <div id="draft-${id}" class="draft-panel" hidden>
                <textarea class="input-field textarea-field" id="notes-${id}" aria-label="第 ${idx + 1} 题草稿" placeholder="写下解题思路" oninput="saveDraft(${id}, this.value)"></textarea>
              </div>
              <div class="instant-feedback" id="instant-feedback-${id}" aria-live="polite" hidden></div>
              ${canGradePractice ? `<button type="button" class="practice-grade" id="practice-grade-${id}" onclick="submitPracticeGrade(${id})">提交 / AI 批改</button>` : ''}
              ${canGradePractice || q.type === 'long-answer' ? `<div class="grading-status" id="grade-status-${id}" aria-live="polite" hidden></div>` : ''}
              <button type="button" class="answer-toggle" id="answer-toggle-${id}" onclick="toggleAnswer(${id})" aria-controls="expl-${id}" aria-expanded="false">
                ${icon('down')} <span>显示答案 &amp; 解析</span>
              </button>
              <div class="explanation-drawer" id="expl-${id}" hidden>
                <div class="explanation-content"><div class="answer-line${stacked ? ' answer-line--stacked' : ''}"><span class="answer-label">${q.answerUnconfirmed ? '待核对' : '参考答案'}</span>${q.answerUnconfirmed ? '' : stacked ? '<div>' + renderRichTextHtml(answer) + '</div>' : '<span>' + renderRichTextHtml(answer) + '</span>'}</div>${renderFigure(figures, q.answerFigure)}${renderStudyAnnotations(q.annotations)}<div>${renderRichTextHtml(q.explanation, 'explanation')}</div>${renderAnnotatedPassage(passageContent, q.passageHighlights)}</div>
              </div>
            </article>`;
          }).join('')}
        </form>
      </div>

      <div class="mobile-controls" id="mobileControls">
        <button type="button" id="prevQuestion" onclick="stepQuestion(-1)">${icon('left')} 上一题</button>
        <button type="button" aria-controls="questionDrawer" aria-expanded="false" onclick="toggleDrawer(this)">${icon('grid')} <span id="mobileQuestionPosition">答题卡 1/${paper.questions.length}</span></button>
        <button type="button" id="nextQuestion" onclick="stepQuestion(1)">下一题 ${icon('right')}</button>
      </div>
    </div>

    <button type="button" class="backdrop" aria-label="关闭答题卡" tabindex="-1" onclick="closeDrawer()"></button>
    <aside class="question-drawer surface" id="questionDrawer" aria-labelledby="drawerTitle" hidden>
      <div class="drawer-handle" id="drawerHandle" aria-hidden="true"></div>
      <div class="drawer-heading">
        <h2 id="drawerTitle">答题卡</h2>
        <button type="button" id="wrongFilter" aria-pressed="false" onclick="toggleWrongFilter()">${icon('wrong')} 只看错题</button>
        <button type="button" id="closeDrawer" aria-label="关闭答题卡" onclick="closeDrawer()">${icon('close')}</button>
      </div>
      <div class="question-index" id="questionIndex">
        ${paper.questions.map((q, idx) => `<button type="button" aria-label="转到第 ${idx + 1} 题" id="jump-${Number(q.id)}" onclick="jumpToQuestion(${idx})">${idx + 1}</button>`).join('')}
      </div>
    </aside>
  </main>
  <dialog class="figure-dialog" id="figureDialog" aria-label="放大图示">
    <button type="button" class="figure-dialog-close" aria-label="关闭图示" onclick="this.closest('dialog').close()">${icon('close')}</button>
    <div id="figureDialogContent"></div>
  </dialog>
  <script id="tpaper-data" type="application/json">${safeJson}</script>
  <script>
${buildStandaloneClientScript({
    gradingEndpoint,
    parentOrigin,
    emojiSource: EMOJI.toString(),
    markdownCodeSource: MARKDOWN_CODE.toString(),
    useViewerBridge: Boolean(options.useViewerBridge),
    hasBilingual,
    checkIconHtml: icon('check'),
    wrongIconHtml: icon('wrong'),
  })}
  </script>
</body>
</html>`;
}
