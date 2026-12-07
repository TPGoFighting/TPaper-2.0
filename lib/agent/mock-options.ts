import type { MockDifficulty, MockScale } from '../sample-papers';
import type { MockExamOptions, UploadMode } from './types';

const VALID_MODES = new Set<UploadMode>(['transcribe', 'mock-material', 'mock-paper']);
const VALID_DIFFICULTIES = new Set<MockDifficulty>(['easy', 'standard', 'hard']);
const VALID_SCALES = new Set<MockScale>(['match', 'material', 'custom', 'quiz', 'standard']);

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

  return {
    mode,
    ...(difficulty && { difficulty }),
    ...(scale && { scale }),
    ...(customQuestionCount !== undefined && { customQuestionCount }),
    ...(customSpec && { customSpec }),
    ...(focusNote && { focusNote }),
    ...(wrongQuestionIds && { wrongQuestionIds }),
  };
}
