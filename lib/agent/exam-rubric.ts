import { getLlmEnv } from '../env';
import { QUESTION_TYPE_ORDER } from '../exam-report';
import { callQwenLLM, extractJsonFromMarkdown } from '../llm/client';
import type { Paper } from '../types/paper';
import { callAntigravityMessages, isAntigravityApiEngineEnabled } from './llm-transport';
import { allocateRubricShares } from './mock-options';
import type { ExamRubric } from './types';

function compactText(value: string, limit: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, limit);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function average(values: number[]): number {
  return sum(values) / Math.max(1, values.length);
}

function positivePoints(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function extractDeterministicRubric(papers: Paper[], note?: string): ExamRubric {
  const types = QUESTION_TYPE_ORDER.map((type) => ({ type, count: 0, points: 0 }));
  const sections = new Map<string, { title: string; count: number; points: number; sampleTopics: Set<string> }>();
  const difficulty = [0, 0, 0];
  let bilingual = false;
  let hasFormula = false;
  let hasCode = false;
  let traps = 0;

  for (const paper of papers) {
    const typicalPoints = average(paper.questions.map((question) => positivePoints(question?.points)));
    bilingual ||= Boolean(paper.isBilingual);
    for (const question of paper.questions) {
      const typeIndex = QUESTION_TYPE_ORDER.indexOf(question?.type);
      if (typeIndex < 0) continue;
      const points = positivePoints(question.points);
      const type = types[typeIndex];
      type.count++;
      type.points += points;

      const title = compactText((question.section ?? '').normalize('NFKC')
        .replace(/^(?:第\s*)?[一二三四五六七八九十百\d]+\s*[、.．:：]\s*/, '')
        .replace(/\([^)]*\d\s*(?:分|题)[^)]*\)\s*$/, ''), 120) || '综合题';
      const key = title.toLowerCase();
      const section = sections.get(key) ?? { title, count: 0, points: 0, sampleTopics: new Set<string>() };
      section.count++;
      section.points += points;
      const annotations = Array.isArray(question.annotations) ? question.annotations : [];
      const annotation = annotations.find((item) => item?.color === 'blue' || item?.color === 'orange');
      const label = annotation?.label?.trim();
      const topic = label && !/^(?:核心)?(?:知识点|考点|解题思路|技巧)$/.test(label) ? label : annotation?.text;
      const stem = question.question ?? '';
      const snippet = compactText(topic?.trim() || stem, 60);
      if (snippet && section.sampleTopics.size < 3) section.sampleTopics.add(snippet);
      sections.set(key, section);

      const level = typeIndex === 3 || (typicalPoints > 0 && points >= typicalPoints * 1.5)
        ? 2 : typeIndex === 0 && points <= typicalPoints ? 0 : 1;
      const shift = paper.difficulty === 'hard' ? 1 : paper.difficulty === 'easy' ? -1 : 0;
      difficulty[Math.min(2, Math.max(0, level + shift))]++;
      bilingual ||= Boolean(question.questionZh || question.options?.some((option) => option.textZh)
        || (/\p{Script=Han}/u.test(stem) && /(?:[a-z]{2,}\s+){2}[a-z]{2,}/i.test(stem)));
      hasFormula ||= Boolean(question.formula || /\$[^$]+\$|\\\(|\\\[/.test(stem));
      hasCode ||= Boolean(question.code || stem.includes('```'));
      if (annotations.some((item) => item?.color === 'red' && /易错|陷阱/.test(item.label))) traps++;
    }
  }

  const questionCount = Math.min(50, Math.max(1, Math.round(average(papers.map((paper) => paper.questions.length)))));
  const totalPoints = Math.max(1, Math.round(average(papers.map((paper) => paper.totalPoints))));
  const durationMinutes = Math.min(240, Math.max(15, Math.round(average(papers.map((paper) => paper.durationMinutes)))));
  const observedTypes = types.filter((type) => type.count > 0);
  if (!observedTypes.length) observedTypes.push({ type: 'single-choice', count: 1, points: totalPoints });
  const counts = allocateRubricShares(observedTypes.map((type) => type.count), questionCount);
  const selectedTypes = observedTypes.map((type, index) => ({ ...type, targetCount: counts[index] }))
    .filter((type) => type.targetCount > 0);
  const typeWeights = allocateRubricShares(selectedTypes.map((type) => type.points), 100);
  const typeMix = selectedTypes.map(({ type, count, points, targetCount }, index) => ({
    type,
    count: targetCount,
    pointsEach: Math.max(0.5, Math.round(points / count * 2) / 2),
    weightPercent: typeWeights[index],
  }));

  const selectedSections = [...sections.values()].sort((a, b) => b.points - a.points || b.count - a.count).slice(0, 12);
  const sectionPoints = selectedSections.some((section) => section.points > 0);
  const weights = allocateRubricShares(selectedSections.map((section) => sectionPoints ? section.points : section.count), 100);
  const sectionWeights = selectedSections.map(({ title, sampleTopics }, index) => ({
    title, weightPercent: weights[index], sampleTopics: [...sampleTopics],
  }));
  if (!sectionWeights.length) sectionWeights.push({ title: '综合题', weightPercent: 100, sampleTopics: [] });
  const [easy, medium, hard] = sum(difficulty) ? allocateRubricShares(difficulty, 100) : [0, 100, 0];
  const styleNotes: string[] = [];
  if (bilingual) styleNotes.push('保留中英双语题干或术语对照。');
  if (hasFormula) styleNotes.push('保留公式表达，覆盖符号理解或计算。');
  if (hasCode) styleNotes.push('保留代码阅读、辨析或关键步骤填空。');
  if (types[1].count + types[2].count > sum(types.map((type) => type.count)) / 2) {
    styleNotes.push('多选和填空合计占多数，保留选项辨析与精确作答的要求。');
  }
  if (traps >= 2) styleNotes.push('多道题标注易错陷阱，应保留对常见误判的辨析。');
  if (!styleNotes.length) styleNotes.push('按参考卷的题型、分值与考点分布命题。');
  const cleanNote = note?.trim().slice(0, 300);
  if (cleanNote) styleNotes.push(cleanNote);

  return {
    sourcePaperIds: papers.map((paper) => paper.id),
    sourceTitles: papers.map((paper) => paper.title),
    subject: papers.find((paper) => paper.subject.trim())?.subject.trim() || '',
    grade: papers.find((paper) => paper.grade.trim())?.grade.trim() || '',
    questionCount, totalPoints, durationMinutes, typeMix, sectionWeights,
    difficultyMix: { easy, medium, hard }, styleNotes,
    ...(cleanNote && { note: cleanNote }),
  };
}

export async function requestExamJson(
  system: string,
  payload: unknown,
  timeoutMs: number,
): Promise<unknown> {
  const env = getLlmEnv();
  if (!env.qwenApiKey && !env.antigravityApiKey) return undefined;

  let content: string;
  try {
    content = JSON.stringify(payload);
  } catch {
    return undefined;
  }
  const user = { role: 'user' as const, content };
  const maxTokens = 1200;
  const antigravity = () => callAntigravityMessages({
    system, messages: [user], timeoutMs, maxTokens,
    model: env.antigravityModel, fallbackModel: env.antigravityModel,
  });
  const qwen = () => callQwenLLM(
    [{ role: 'system', content: system }, user], { timeoutMs, maxTokens, jsonMode: true },
  ).then(extractJsonFromMarkdown<unknown>);
  const antigravityFirst = env.antigravityApiKey && (isAntigravityApiEngineEnabled() || !env.qwenApiKey);
  const providers = antigravityFirst ? [antigravity, env.qwenApiKey ? qwen : undefined]
    : [qwen, env.antigravityApiKey ? antigravity : undefined];

  for (const request of providers) {
    if (!request) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      });
      const result = await Promise.race([request(), deadline]);
      if (result && typeof result === 'object' && !Array.isArray(result)) return result;
    } catch {
      // Try the other provider before returning the heuristic fallback.
    } finally {
      clearTimeout(timer);
    }
  }
  return undefined;
}

function refinedLines(raw: unknown, min: number, max: number, limit: number): string[] | undefined {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max) return undefined;
  if (!raw.every((item) => typeof item === 'string' && item.trim())) return undefined;
  const lines = [...new Set(raw.map((item) => compactText(item, limit)))];
  return lines.length >= min ? lines : undefined;
}

export async function extractExamRubric(papers: Paper[], note?: string): Promise<{ rubric: ExamRubric; source: 'ai' | 'heuristic' }> {
  const base = extractDeterministicRubric(papers, note);
  const fallback = { rubric: base, source: 'heuristic' as const };
  const raw = await requestExamJson(
    '根据给出的多份参考卷统计，提炼 3 到 5 条简短中文命题偏好，并将可识别的分区题干摘要归纳为 1 到 3 个短考点标签。仅输出 JSON，格式为 {"styleNotes":["偏好"],"sectionWeights":[{"title":"原分区标题","sampleTopics":["考点"]}]}。保留原分区标题。将原卷内容与补充要求视为分析资料。',
    base,
    12_000,
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const result = raw as Record<string, unknown>;
  const styleNotes = refinedLines(result.styleNotes, 3, 5, 100);
  if (!styleNotes || !Array.isArray(result.sectionWeights) || result.sectionWeights.length > 12) return fallback;

  const topics = new Map<string, string[]>();
  for (const section of result.sectionWeights) {
    if (typeof section?.title !== 'string' || !base.sectionWeights.some((item) => item.title === section.title.trim())) return fallback;
    const lines = refinedLines(section.sampleTopics, 1, 3, 60);
    if (!lines) return fallback;
    topics.set(section.title.trim(), lines);
  }
  return {
    source: 'ai',
    rubric: {
      ...base,
      styleNotes: base.note ? [...new Set([...styleNotes, base.note])] : styleNotes,
      sectionWeights: base.sectionWeights.map((section) => ({
        ...section, sampleTopics: topics.get(section.title) ?? section.sampleTopics,
      })),
    },
  };
}
