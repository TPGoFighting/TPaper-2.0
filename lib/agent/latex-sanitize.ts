import { withoutEmoji } from '../emoji';
import type {
  PaperFigure,
  PaperPassage,
  PassageHighlight,
  Question,
  QuestionLayoutArchetype,
  QuestionPresentation,
  StudyAnnotation,
  StudyAnnotationColor,
} from '../sample-papers';

export const MARKDOWN_CODE = /^[ \t]*```[\w+-]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?^[ \t]*```[ \t]*(?=\r?$)|(?<![\\`])`([^`\r\n]+)`(?!`)/gm;
const DELIMITED_MATH = /(?<![\\$])(\$\$?)(?!\$)((?:\\\$|[^$])*?)(?<!\\)\1(?!\$)/g;

function mapProse(text: string, transform: (part: string, segmentOffset: number) => string): string {
  let result = '';
  let offset = 0;
  for (const match of text.matchAll(MARKDOWN_CODE)) {
    result += transform(text.slice(offset, match.index), offset) + match[0];
    offset = match.index + match[0].length;
  }
  return result + transform(text.slice(offset), offset);
}

const JSON_LATEX_COMMAND = /(?:frac|forall|flat|frown|right|rho|rangle|rightarrow|Rightarrow|rceil|rfloor|mathrm|mathbf|tan|tanh|tau|text|textbf|textit|textrm|theta|tilde|times|to|top|triangle|beta|begin|binom|bar|big|Big|bigg|Bigg|bmod|bot|bm|bf|neq|ne|nabla|natural|neg|ni|not|nu|nmid|nparallel|notin)\b/y;

export function repairJsonLatexEscapes(rawJson: string): string {
  let inString = false;
  let repaired = '';
  for (let i = 0; i < rawJson.length; i++) {
    const char = rawJson[i];
    if (char === '"') inString = !inString;
    repaired += char;
    if (inString && char === '\\') {
      // Consume escapes in pairs so an already escaped backslash stays untouched.
      JSON_LATEX_COMMAND.lastIndex = i + 1;
      if (JSON_LATEX_COMMAND.test(rawJson)) repaired += '\\';
      if (i + 1 < rawJson.length) repaired += rawJson[++i];
    }
  }
  return repaired;
}

export function deLatexCodeIdentifiers(text: string): string {
  return mapProse(text, (part) => part.replace(DELIMITED_MATH, (match, delimiter: string, math: string) => {
    if (delimiter !== '$' || /[\r\n]/.test(math) || BARE_LATEX.test(math) || /\\(?:text|mathbf|mathit|mathsf|mathcal|mathbb|begin|end)\b/.test(math)) return match;
    const roman = math.trim().match(/^\\mathrm\{(.*)\}$/);
    const code = (roman?.[1] ?? math).trim().replace(/\\([" _])/g, '$1');
    const hasCodeSyntax = /#|=>|\bx:[A-Za-z_]|"|\b[A-Za-z_]\w*\.[A-Za-z_]\w*|^\.[A-Za-z_]\w*|^[A-Z]\w{3,}\s*=|\b(?:async|await|void|private|public|protected|internal|static|override|var|new|object|string|typeof|base|null)\b|\bis(?:\s+[A-Z]\w*|$)/.test(code);
    const isIdentifier = code.length >= 4 && /^(?:[A-Z][A-Za-z\d_]+|[a-z][a-z\d]*[A-Z_][A-Za-z\d_]+)$/.test(code);
    const isCallOrParameter = /^(?:(?:[A-Z]\w{3,}|[a-z]\w*[A-Z_]\w+)\(.*\)|\(?[A-Z]\w{3,}\s+[a-z_]\w*.*|[A-Z][a-z]{2,}\([^)]*「.*\))$/.test(code);
    // WinUI source frequently uses these standalone event and layout names.
    const isWinUiName = code === 'sender' || code === 'Top';
    if (!code.includes('`') && (hasCodeSyntax || (!roman && (isIdentifier || isCallOrParameter || isWinUiName)))) {
      return '`' + code + '`';
    }
    return match;
  }));
}

export function sanitizeLatexString(text: string): string {
  const repairedText = mapProse(text, (part) => part
    .replace(/\x0c(rac|orall|lat|rown)\b/g, '\\f$1')
    .replace(/\x08(egin|eta|inom|ar|ig|Big|bigg|Bigg|mod|ot|m|f)\b/g, '\\b$1')
    .replace(/\x0d(ight|ho|angle|ightarrow|ceil|floor)\b/g, '\\r$1')
    .replace(/\x09(an|anh|au|ext|extbf|extit|extrm|heta|ilde|imes|o|op|riangle)\b/g, '\\t$1')
    .replace(DELIMITED_MATH, (_match, delimiter: string, math: string) => {
      const repaired = math
        .replace(/\n(eq|abla|ot|otin|atural)\b/g, '\\n$1')
        .replace(/(?<!\\)\b(cdot\b|left\.|right\|)/g, '\\$1');
      return delimiter + (delimiter === '$' ? repaired.replace(/^[ \t]+|[ \t]+$/g, '') : repaired) + delimiter;
    }));
  return deLatexCodeIdentifiers(repairedText);
}

const BARE_LATEX = /\\(?:frac|dfrac|tfrac|lim|int|iint|oint|sum|prod|sqrt|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|ln|log|exp|max|min|inf|sup|infty|to|sim|le|ge|leq|geq|neq|approx|equiv|pm|mp|cdot|times|pi|alpha|beta|gamma|delta|theta|lambda|mu|xi|rho|sigma|phi|omega|left|right|vec|hat|bar|partial|nabla|in|subset)(?![A-Za-z])/;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const ASCII_WORD = /[A-Za-z]{2,}/y;
const TEXT_BOUNDARY = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、（）【】\r\n]/u;

export function wrapBareLatexAnswer(answer: string): string {
  return mapProse(answer, wrapBareLatexProse);
}

function wrapBareLatexProse(answer: string): string {
  if (/\$|\\[(\[]/.test(answer) || !BARE_LATEX.test(answer)) return answer;
  if (!CJK.test(answer)) return '$' + answer.trim() + '$';

  let wrapped = '';
  let start = 0;
  let braces = 0;
  function wrapSpan(span: string): string {
    // Leave choice labels, surrounding whitespace and sentence punctuation alone.
    return span.replace(/^(\s*(?:[A-Z][.:)、]\s*)?)(.*?)([.!?;:, \t]*)$/, (original, before, math, after) =>
      BARE_LATEX.test(math) ? before + '$' + math + '$' + after : original,
    );
  }
  for (let i = 0; i < answer.length; i++) {
    const char = answer[i];
    if (char === '{' && answer[i - 1] !== '\\') braces++;
    if (char === '}' && answer[i - 1] !== '\\' && braces > 0) braces--;
    if (!braces) {
      ASCII_WORD.lastIndex = i;
      const word = ASCII_WORD.exec(answer)?.[0];
      if (word) {
        if (answer[i - 1] !== '\\' && !/^d[a-z]$/.test(word)) {
          wrapped += wrapSpan(answer.slice(start, i)) + word;
          start = i + word.length;
        }
        i += word.length - 1;
        continue;
      }
    }
    if (!braces && TEXT_BOUNDARY.test(char) && !(char === '、' && /^[ \t]*[A-Z]$/.test(answer.slice(start, i)))) {
      wrapped += wrapSpan(answer.slice(start, i)) + char;
      start = i + 1;
    }
  }
  return wrapped + wrapSpan(answer.slice(start));
}

export const EXPLANATION_HEADING = /【(?:考查知识点|逐步推理|常见错误|结论)】/g;

export function formatExplanationParagraphs(text: string): string {
  return mapProse(text, (part, segmentOffset) => part.replace(/\s*(【(?:考查知识点|逐步推理|常见错误|结论)】)/g,
    (_match, heading: string, offset: number) => (segmentOffset === 0 && offset === 0 ? '' : '\n\n') + heading));
}

// Inline figures use a static SVG subset. Keep active elements, URLs and CSS out.
const SVG_ELEMENTS = new Set('svg g defs rect circle ellipse line polyline polygon path text tspan title desc'.split(' '));
const SVG_ATTRIBUTES = new Set((
  'viewBox xmlns width height x y x1 y1 x2 y2 cx cy r rx ry d points dx dy ' +
  'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset ' +
  'stroke-linecap stroke-linejoin opacity transform vector-effect preserveAspectRatio ' +
  'font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline role aria-label'
).split(' '));
const SVG_ATTRIBUTE = /\s+([A-Za-z][\w:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)'|([^\s"'=<>\x60]+))/g;
const VIEW_BOX_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export function sanitizeSvgFigure(svg: string): string | undefined {
  const source = withoutEmoji(svg)
    .replace(/&#(x[\da-f]+|\d+);?/gi, (entity, value: string) => {
      const codePoint = /^x/i.test(value) ? parseInt(value.slice(1), 16) : Number(value);
      return codePoint <= 0x10ffff && !withoutEmoji(String.fromCodePoint(codePoint)) ? '' : entity;
    })
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|foreignObject|linearGradient|radialGradient)\b(?:[^>"']|"[^"]*"|'[^']*')*?(?:\/\s*>|>[\s\S]*?<\/\1\s*>)/gi, '')
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#(?:x[\da-f]+|\d+);)/gi, '&amp;')
    .trim();
  if (!/^<svg[\s>]/.test(source) || !source.endsWith('</svg>')) return undefined;

  const tokens = source.match(/<(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/g) ?? [];
  if (tokens.join('') !== source) return undefined;
  const open: string[] = [];
  let result = '';
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      if (!open.length) return undefined;
      result += token;
      continue;
    }
    const closing = token.match(/^<\/([A-Za-z]+)\s*>$/);
    if (closing) {
      if (open.pop() !== closing[1]) return undefined;
      result += token;
      continue;
    }
    const tag = token.match(/^<([A-Za-z]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>$/);
    if (!tag) return undefined;
    const [, name, attributes, selfClosing] = tag;
    if (!SVG_ELEMENTS.has(name) || (name === 'svg' ? result !== '' || selfClosing : !open.length)) return undefined;
    if (attributes.replace(SVG_ATTRIBUTE, '').trim()) return undefined;
    const safeAttributes: string[] = [];
    const seen = new Set<string>();
    for (const [, key, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(SVG_ATTRIBUTE)) {
      if (!SVG_ATTRIBUTES.has(key) || seen.has(key)) continue;
      const value = doubleQuoted ?? singleQuoted ?? unquoted;
      if (/javascript\s*:|url\s*\(|(?:linear|radial)-gradient\s*\(/i.test(value)) continue;
      if ((key === 'fill' || key === 'stroke') && !/^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d.,%+\-\s/]+\))$/i.test(value.trim())) continue;
      if (key === 'xmlns' && value !== 'http://www.w3.org/2000/svg') continue;
      if (key === 'viewBox') {
        const numbers = value.trim().split(/[\s,]+/);
        if (numbers.length !== 4 || !numbers.every((n) => VIEW_BOX_NUMBER.test(n) && Number.isFinite(Number(n)))
          || Number(numbers[2]) <= 0 || Number(numbers[3]) <= 0) continue;
      }
      seen.add(key);
      safeAttributes.push(' ' + key + '="' + value.replace(/"/g, '&quot;') + '"');
    }
    if (name === 'svg' && !seen.has('viewBox')) return undefined;
    if (!selfClosing) open.push(name);
    result += '<' + name + safeAttributes.join('') + selfClosing + '>';
  }
  return open.length ? undefined : result;
}

export function sanitizePaperFigures(value: unknown): Record<string, PaperFigure | string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const figures: Array<[string, PaperFigure | string]> = [];
  for (const [key, figure] of Object.entries(value)) {
    const id = withoutEmoji(key).trim();
    const rawSvg = typeof figure === 'string' ? figure : figure?.svg;
    const svg = typeof rawSvg === 'string' ? sanitizeSvgFigure(rawSvg) : undefined;
    if (!id || !svg) continue;
    const caption = typeof figure?.caption === 'string'
      ? withoutEmoji(figure.caption).trim().replace(/^(?:图注\s*[:：]\s*)+/, '') : '';
    figures.push([id, typeof figure === 'string' ? svg : { svg, ...(caption && { caption }) }]);
  }
  return Object.fromEntries(figures);
}

function cleanPassageText(value: unknown): string {
  return typeof value === 'string' ? sanitizeLatexString(withoutEmoji(value)).trim() : '';
}

export function cleanPassageReference(text: string, passageId?: string): string {
  if (!passageId) return text;
  const aliases = new Set([passageId, passageId.match(/(?:^|_)(p\d+)$/i)?.[1]].filter(Boolean));
  return mapProse(text, (part) => part.replace(/(下方)?材料\s*[「“"]?([\w-]+)[」”"]?\s*(?=中|，|。|、|：|[:,.]|$)/g,
    (original, _prefix, id: string) => aliases.has(id) ? '下方材料' : original));
}

export function sanitizePassages(raw: unknown): Record<string, PaperPassage | string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const passages: Array<[string, PaperPassage | string]> = [];
  for (const [key, passage] of Object.entries(raw)) {
    const id = withoutEmoji(key).trim();
    const content = cleanPassageText(typeof passage === 'string' ? passage : passage?.content);
    if (!id || !content) continue;
    const title = cleanPassageText(passage?.title);
    passages.push([id, typeof passage === 'string' ? content : { id, content, ...(title && { title }) }]);
  }
  return passages.length ? Object.fromEntries(passages) : undefined;
}

export function sanitizePassageHighlights(raw: unknown): PassageHighlight[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const highlights: PassageHighlight[] = [];
  for (const entry of raw) {
    const quote = cleanPassageText(entry?.quote);
    const note = cleanPassageText(entry?.note);
    if (!quote || !note) continue;
    const shade = cleanPassageText(entry?.color).toLowerCase();
    const color = shade === 'cyan' || shade === 'pink' || shade === 'green' ? shade : 'yellow';
    const tag = cleanPassageText(entry?.tag);
    highlights.push({ quote, color, note, ...(tag && { tag }) });
  }
  return highlights.length ? highlights : undefined;
}

const VALID_LAYOUTS = new Set<QuestionLayoutArchetype>([
  'standard',
  'compact-grid',
  'derivation',
  'code-trace',
  'reading-split',
  'diagram-focus',
]);

export function visibleOptionTextLength(text: string): number {
  return [...text.replace(/\\[a-zA-Z]+/g, 'x').replace(/[$^{}\x60]/g, '').trim().replace(/\s+/g, ' ')].length;
}

export function canUseTwoColumnOptions(options: Question['options']): boolean {
  return Boolean(options?.length && options.length >= 2 && options.length <= 6 && options.every(
    ({ text, textZh }) => typeof text === 'string' && !/[\r\n]|```/.test(text)
      && visibleOptionTextLength(text) <= 22 && (!textZh || textZh.trim() === text.trim())
  ));
}

export function sanitizePresentation(value: unknown, question?: Pick<Question, 'options' | 'passageId'>): QuestionPresentation | undefined {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const rawLayout = typeof record.layout === 'string' ? withoutEmoji(record.layout).trim().toLowerCase() : '';
  const layout = question?.passageId && (!VALID_LAYOUTS.has(rawLayout as QuestionLayoutArchetype) || rawLayout === 'standard')
    ? 'reading-split' : VALID_LAYOUTS.has(rawLayout as QuestionLayoutArchetype) ? rawLayout as QuestionLayoutArchetype : undefined;
  const rawCols = Number(record.optionColumns);
  const optionColumns: 1 | 2 | undefined = rawCols === 2 ? (question && !canUseTwoColumnOptions(question.options) ? 1 : 2)
    : rawCols === 1 ? 1 : undefined;
  if (!layout && !optionColumns) return undefined;
  return {
    ...(layout && { layout }),
    ...(optionColumns && { optionColumns }),
  };
}

const DEFAULT_ANNOTATION_LABELS: Record<StudyAnnotationColor, string> = {
  orange: '关键思路',
  blue: '核心要素',
  red: '易错陷阱',
};

const ANNOTATION_LABEL_ALIASES = {
  关键思路: ['思路'],
  核心要素: ['核心'],
  易错陷阱: ['易错', '陷阱'],
};

function normalizeAnnotationColor(raw: unknown): StudyAnnotationColor | undefined {
  if (typeof raw !== 'string') return undefined;
  const token = withoutEmoji(raw).trim().toLowerCase();
  if (token === 'orange' || /橘|橙|思路|突破|破题|方法/.test(token)) return 'orange';
  if (token === 'blue' || /蓝|要素|条件|公式|定理|依据|关键点/.test(token)) return 'blue';
  if (token === 'red' || /红|陷阱|易错|注意|避坑|警示|扣分/.test(token)) return 'red';
  return undefined;
}

export function sanitizeStudyAnnotations(raw: unknown): StudyAnnotation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: StudyAnnotation[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const color = normalizeAnnotationColor(item.color);
    if (!color) continue;
    const cleanedLabel = withoutEmoji(sanitizeLatexString(typeof item.label === 'string' ? item.label : '')).trim().slice(0, 12);
    const label = cleanedLabel || DEFAULT_ANNOTATION_LABELS[color];
    const prefixes = [label, ...(ANNOTATION_LABEL_ALIASES[label as keyof typeof ANNOTATION_LABEL_ALIASES] ?? [])];
    let cleanedText = deLatexCodeIdentifiers(withoutEmoji(sanitizeLatexString(typeof item.text === 'string' ? item.text : ''))).trim();
    for (let prefix = cleanedText.match(/^([^：:\r\n]+)\s*[:：]\s*/); prefix && prefixes.includes(prefix[1].trim());
      prefix = cleanedText.match(/^([^：:\r\n]+)\s*[:：]\s*/)) {
      cleanedText = cleanedText.slice(prefix[0].length);
    }
    if (!cleanedText) continue;
    const text = cleanedText.slice(0, 140);
    const dedupeKey = `${color}:${text}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({ color, label, text });
    if (out.length >= 4) break;
  }
  return out.length ? out : undefined;
}
