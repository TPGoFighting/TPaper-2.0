import { PaperBrief } from './types';

export interface ReviewResult {
  passed: boolean;
  issues: string[];
  repairedHtml?: string;
}

const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}|\uFE0F|\u20E3/u;
const GRID_BACKGROUND = /\bbackground(?:-image)?\s*:\s*linear-gradient\(\s*to\s+right\s*,\s*(rgba\([^)]*\))\s+1px\s*,\s*transparent\s+1px\s*\)\s*,\s*linear-gradient\(\s*to\s+bottom\s*,\s*\1\s+1px\s*,\s*transparent\s+1px\s*\)\s*(?=[;}]|$)/gi;

function hasMobileViewport(styles: string): boolean {
  for (const media of styles.matchAll(/@media[^{}]*max-width\s*:\s*(\d+)px[^{}]*\{/gi)) {
    if (Number(media[1]) > 768) continue;
    const rules = styles.slice(media.index! + media[0].length);
    let depth = 1;
    for (const token of rules.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{}]/g)) {
      if (token[0] === '{') depth++;
      if (token[0] === '}' && --depth === 0) {
        if (/\b100dvh\b/i.test(rules.slice(0, token.index))) return true;
        break;
      }
    }
  }
  return false;
}

/**
 * QA Auditor 校验题量、公式界定符、交互模块和独立 HTML 的视觉契约。
 */
export async function reviewArtifact(
  html: string,
  brief: PaperBrief,
): Promise<ReviewResult> {
  const issues: string[] = [];

  // Content QA Check 1: 题量一致性检查
  const questionCountInHtml = (html.match(/class="q-card"/g) || []).length;
  if (questionCountInHtml !== brief.totalQuestions) {
    issues.push(`HTML 中的题目数量 (${questionCountInHtml}) 与 Brief (${brief.totalQuestions}) 不一致`);
  }

  // Content QA Check 2: KaTeX 标签闭合性与语法
  const openFormulas = (html.match(/\$\$/g) || []).length;
  if (openFormulas % 2 !== 0) {
    issues.push('KaTeX 公式界定符 $$ 存在未闭合情况');
  }

  // Browser QA Check 3: 是否包含核心交互要素
  if (!/\bfunction\s+submitTest\s*\(/.test(html) || !/\sid\s*=\s*["']timerBadge["']/.test(html)) {
    issues.push('缺少核心提交或计时交互模块');
  }

  if (/\/tabbit-logo/i.test(html)) {
    issues.push('仍引用旧品牌资源 /tabbit-logo');
  }

  const decodedHtml = html.replace(/&#(x[\da-f]+|\d+);/gi, (entity, value: string) => {
    const codePoint = value.toLowerCase().startsWith('x') ? parseInt(value.slice(1), 16) : Number(value);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
  if (EMOJI.test(decodedHtml)) {
    issues.push('包含 Emoji 字符');
  }

  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((match) => match[1].replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n');
  const inlineStyles = [...html.matchAll(/<[^>]+\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map((match) => match[1] ?? match[2])
    .join('\n');
  const nonGridStyles = styles.replace(/\{[^{}]*\}/g, (rule) =>
    /\bbackground-size\s*:\s*24px\s+24px\s*(?:;|})/i.test(rule) ? rule.replace(GRID_BACKGROUND, '') : rule
  );
  if (/(?:linear|radial)-gradient\s*\(/i.test(nonGridStyles + inlineStyles)) {
    issues.push('包含非网格的装饰性渐变（linear-gradient / radial-gradient）');
  }

  if (!hasMobileViewport(styles)) {
    issues.push('缺少移动端 100dvh 单题布局');
  }
  if (!/<(?:section|div|main|aside|nav)\b[^>]*\sid\s*=\s*(["'])(?:paper-?)?portal\1/i.test(html)) {
    issues.push('缺少 Portal 门户结构');
  }

  return {
    passed: issues.length === 0,
    issues,
  };
}
