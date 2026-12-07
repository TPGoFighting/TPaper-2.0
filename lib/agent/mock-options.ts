import { QUESTION_TYPE_ORDER } from '../exam-report';
import type { MockDifficulty, MockScale } from '../sample-papers';
import type { ExamRubric, MockExamOptions, RubricQuestionType, UploadMode } from './types';

const VALID_MODES = new Set<UploadMode>(['transcribe', 'mock-material', 'mock-paper']);
const VALID_DIFFICULTIES = new Set<MockDifficulty>(['easy', 'standard', 'hard']);
const VALID_SCALES = new Set<MockScale>(['match', 'material', 'custom', 'quiz', 'standard']);
const PAPER_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

export function parseSourcePaperIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 5) {
    throw new Error('参考试卷编号须包含 1 到 5 项');
  }
  const ids = new Set<string>();
  for (const id of raw) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!PAPER_ID_PATTERN.test(trimmed)) throw new Error('参考试卷编号无效');
    ids.add(trimmed);
  }
  return [...ids];
}

export function allocateRubricShares(values: number[], target: number): number[] {
  const largest = Math.max(...values);
  const scaled = values.map((value) => largest > 0 ? value / largest : 1);
  const total = scaled.reduce((sum, value) => sum + value, 0);
  const shares = scaled.map((value) => value / total * target);
  const units = shares.map(Math.floor);
  const remaining = target - units.reduce((sum, value) => sum + value, 0);
  const ranked = shares.map((share, index) => ({ index, remainder: share - units[index] }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { index } of ranked.slice(0, remaining)) units[index] += 1;
  return units;
}

function rubricRecord(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`考情${label}格式无效`);
  return raw as Record<string, unknown>;
}

function rubricText(raw: unknown, label: string, max: number, required = false): string {
  if (typeof raw !== 'string' || (required && !raw.trim())) throw new Error(`考情${label}须为有效文本`);
  return raw.trim().slice(0, max);
}

function rubricTextList(raw: unknown, label: string, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(raw) || raw.length > maxItems) throw new Error(`考情${label}须为最多 ${maxItems} 项的文本列表`);
  return raw.map((value) => rubricText(value, label, maxLength, true));
}

function isFiniteNumber(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw);
}

function isWeight(raw: unknown): raw is number {
  return isFiniteNumber(raw) && raw >= 0;
}

function isQuestionCount(raw: unknown): raw is number {
  return isFiniteNumber(raw) && Number.isInteger(raw) && raw >= 1 && raw <= 50;
}

export function parseExamRubric(raw: unknown): ExamRubric | undefined {
  if (raw === undefined) return undefined;
  const obj = rubricRecord(raw, '配置');
  const { questionCount, totalPoints, durationMinutes } = obj;
  if (!isQuestionCount(questionCount)) throw new Error('考情题量必须为 1 到 50 之间的整数');
  if (!isFiniteNumber(totalPoints) || totalPoints <= 0) throw new Error('考情总分必须为正数');
  if (!isFiniteNumber(durationMinutes) || durationMinutes < 10 || durationMinutes > 300) {
    throw new Error('考情时长须为 10 到 300 分钟');
  }

  if (!Array.isArray(obj.typeMix) || obj.typeMix.length < 1 || obj.typeMix.length > 8) {
    throw new Error('考情题型分布须包含 1 到 8 项');
  }
  const typeMix = obj.typeMix.map((rawItem) => {
    const { type, count, pointsEach, weightPercent } = rubricRecord(rawItem, '题型');
    if (!QUESTION_TYPE_ORDER.includes(type as RubricQuestionType) || !isQuestionCount(count)
      || !isFiniteNumber(pointsEach) || pointsEach <= 0 || !isWeight(weightPercent)) {
      throw new Error('考情题型的类型、题量、单题分值或权重无效');
    }
    return { type: type as RubricQuestionType, count, pointsEach, weightPercent };
  });

  if (!Array.isArray(obj.sectionWeights) || obj.sectionWeights.length > 12) {
    throw new Error('考情分区权重最多包含 12 项');
  }
  const sectionWeights = obj.sectionWeights.map((rawItem) => {
    const { title, weightPercent, sampleTopics } = rubricRecord(rawItem, '分区');
    if (!isWeight(weightPercent)) throw new Error('考情分区权重须为非负数');
    return {
      title: rubricText(title, '分区标题', 120, true),
      weightPercent,
      sampleTopics: rubricTextList(sampleTopics, '分区考点', 3, 120),
    };
  });

  const { easy, medium, hard } = rubricRecord(obj.difficultyMix, '难度分布');
  if (!isWeight(easy) || !isWeight(medium) || !isWeight(hard) || Math.max(easy, medium, hard) === 0) {
    throw new Error('考情难度分布须包含有效的非负权重，且不能全为零');
  }
  const [easyPercent, mediumPercent, hardPercent] = allocateRubricShares([easy, medium, hard], 100);
  const sourcePaperIds = parseSourcePaperIds(obj.sourcePaperIds);
  const sourceTitles = rubricTextList(obj.sourceTitles, '参考卷标题', 5, 200);
  if (sourceTitles.length !== sourcePaperIds.length) throw new Error('考情参考卷标题须与试卷编号一一对应');
  const note = obj.note === undefined ? undefined : rubricText(obj.note, '补充要求', 300);

  return {
    sourcePaperIds, sourceTitles,
    subject: rubricText(obj.subject, '科目', 120),
    grade: rubricText(obj.grade, '学段', 120),
    questionCount, totalPoints, durationMinutes, typeMix, sectionWeights,
    difficultyMix: { easy: easyPercent, medium: mediumPercent, hard: hardPercent },
    styleNotes: rubricTextList(obj.styleNotes, '命题风格', 8, 300),
    ...(note && { note }),
  };
}

export function parseUploadMode(value: unknown): UploadMode {
  if (value === undefined || value === null || value === '') return 'transcribe';
  if (typeof value === 'string' && VALID_MODES.has(value as UploadMode)) {
    return value as UploadMode;
  }
  throw new Error('无效的生成模式');
}

export function parseMockConfig(
  raw: unknown,
  mode: 'mock-material' | 'mock-paper',
): MockExamOptions {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('无效的模拟卷配置');
      }
      obj = parsed as Record<string, unknown>;
    } catch {
      throw new Error('模拟卷配置 JSON 格式无效');
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (raw !== undefined && raw !== null && raw !== '') {
    throw new Error('无效的模拟卷配置');
  }

  let difficulty: MockDifficulty | undefined;
  if (obj.difficulty !== undefined) {
    if (typeof obj.difficulty !== 'string' || !VALID_DIFFICULTIES.has(obj.difficulty as MockDifficulty)) {
      throw new Error('无效的难度设置');
    }
    difficulty = obj.difficulty as MockDifficulty;
  }

  let scale: MockScale | undefined;
  if (obj.scale !== undefined) {
    if (typeof obj.scale !== 'string' || !VALID_SCALES.has(obj.scale as MockScale)) {
      throw new Error('无效的试卷规模设置');
    }
    scale = obj.scale as MockScale;
  }

  let customQuestionCount: number | undefined;
  if (obj.customQuestionCount !== undefined && obj.customQuestionCount !== null && obj.customQuestionCount !== '') {
    if (typeof obj.customQuestionCount !== 'number' || !Number.isInteger(obj.customQuestionCount)
      || obj.customQuestionCount < 1 || obj.customQuestionCount > 50) {
      throw new Error('自定义题量必须为 1 到 50 之间的整数');
    }
    customQuestionCount = obj.customQuestionCount;
  }

  let customSpec: string | undefined;
  if (obj.customSpec !== undefined) {
    if (typeof obj.customSpec !== 'string') throw new Error('自定义标准必须是文本');
    const trimmed = obj.customSpec.trim().slice(0, 300);
    if (trimmed) customSpec = trimmed;
  }

  let focusNote: string | undefined;
  if (obj.focusNote !== undefined) {
    if (typeof obj.focusNote !== 'string') throw new Error('补充要求必须是文本');
    const trimmed = obj.focusNote.trim().slice(0, 300);
    if (trimmed) focusNote = trimmed;
  }

  let wrongQuestionIds: number[] | undefined;
  if (obj.wrongQuestionIds !== undefined) {
    if (!Array.isArray(obj.wrongQuestionIds) || !obj.wrongQuestionIds.every((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)) {
      throw new Error('错题编号列表无效');
    }
    if (obj.wrongQuestionIds.length) {
      wrongQuestionIds = [...new Set(obj.wrongQuestionIds)];
    }
  }

  const sourcePaperIds = obj.sourcePaperIds === undefined ? undefined : parseSourcePaperIds(obj.sourcePaperIds);
  const examRubric = parseExamRubric(obj.examRubric);

  return {
    mode,
    ...(difficulty && { difficulty }),
    ...(scale && { scale }),
    ...(customQuestionCount !== undefined && { customQuestionCount }),
    ...(customSpec && { customSpec }),
    ...(focusNote && { focusNote }),
    ...(wrongQuestionIds && { wrongQuestionIds }),
    ...(sourcePaperIds && { sourcePaperIds }),
    ...(examRubric && { examRubric }),
  };
}
