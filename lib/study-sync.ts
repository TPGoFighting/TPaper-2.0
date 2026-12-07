import { getScopedDb } from './db';

export const MAX_PROGRESS_BYTES = 512 * 1024;
export const MAX_HISTORY_ITEMS = 50;
export const MAX_SYNC_BATCH_ITEMS = 100;

export interface ExamTypeStat {
  earned: number;
  total: number;
  count: number;
}

export interface ExamAiDiagnosis {
  summary: string;
  actions: string[];
  traps: string[];
  generatedAt: string;
}

export interface ExamHistoryItem {
  score: number;
  total: number;
  durationSec: number;
  date: string;
  mode?: 'exam' | 'practice';
  predictedScore?: number;
  guessedIds?: number[];
  wrongIds?: number[];
  typeStats?: Record<string, ExamTypeStat>;
  aiDiagnosis?: ExamAiDiagnosis;
}

export interface WebPaperExtraState {
  mode?: 'practice' | 'exam';
  lang?: string;
  exam?: Record<string, string>;
  startedAt?: number;
  result?: unknown;
}

export interface CanonicalPaperProgress {
  answers: Record<string, string>;
  drafts: Record<string, string>;
  starred: number[];
  wrongIds: number[];
  guessedIds?: number[];
  resolvedWrongIds?: number[];
  reviewDueAt?: number;
  history: ExamHistoryItem[];
  lastPracticeQuestionId?: number;
  pendingMultipleChoices?: Record<string, string>;
  session?: Record<string, unknown>;
  webState?: WebPaperExtraState;
  updatedAt: number;
}

export interface PaperProgressSummary {
  answered: number;
  wrong: number;
  starred: number;
  lastExamAt: number | null;
}

export interface SyncedPaperProgressItem {
  paperId: string;
  progress: CanonicalPaperProgress;
  summary: PaperProgressSummary;
  updatedAt: number;
}

export class InvalidPaperIdError extends Error {
  constructor(paperId: string) {
    super(`Invalid paperId: ${paperId}`);
    this.name = 'InvalidPaperIdError';
  }
}

export class ProgressTooLargeError extends Error {
  constructor() {
    super('Paper progress payload exceeds 512KB limit');
    this.name = 'ProgressTooLargeError';
  }
}

export function isValidPaperId(paperId: string): boolean {
  return /^[a-zA-Z0-9._-]{1,128}$/.test(paperId);
}

function assertValidPaperId(paperId: string): string {
  const trimmed = typeof paperId === 'string' ? paperId.trim() : '';
  if (!isValidPaperId(trimmed)) throw new InvalidPaperIdError(String(paperId));
  return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeStringRecord(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) continue;
    if (typeof value === 'string') {
      if (value.length > 0) result[trimmedKey] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[trimmedKey] = String(value);
    }
  }
  return result;
}

function sanitizePositiveIntList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<number>();
  for (const item of raw) {
    const n = typeof item === 'number' ? item : typeof item === 'string' && /^\d+$/.test(item.trim()) ? Number(item.trim()) : NaN;
    if (Number.isInteger(n) && n > 0) unique.add(n);
  }
  return [...unique].sort((a, b) => a - b);
}

function sanitizePositiveInt(raw: unknown): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function sanitizeTypeStats(raw: unknown): Record<string, ExamTypeStat> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, ExamTypeStat> = {};
  for (const [key, value] of Object.entries(raw)) {
    const typeKey = key.trim().slice(0, 32);
    if (!typeKey || !isRecord(value)) continue;
    const earned = Number(value.earned);
    const total = Number(value.total);
    const count = Number(value.count);
    if (!Number.isFinite(earned) || !Number.isFinite(total) || !Number.isFinite(count)) continue;
    out[typeKey] = {
      earned: Math.max(0, Math.round(earned * 100) / 100),
      total: Math.max(0, Math.round(total * 100) / 100),
      count: Math.max(0, Math.round(count)),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (trimmed) out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeAiDiagnosis(raw: unknown): ExamAiDiagnosis | undefined {
  if (!isRecord(raw)) return undefined;
  const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 600) : '';
  const actions = sanitizeStringList(raw.actions, 6, 240);
  const traps = sanitizeStringList(raw.traps, 6, 240);
  const generatedAt = typeof raw.generatedAt === 'string' && raw.generatedAt.trim()
    ? raw.generatedAt.trim().slice(0, 48)
    : new Date().toISOString();
  if (!summary && actions.length === 0) return undefined;
  return { summary, actions, traps, generatedAt };
}

function sanitizeReviewDueAt(raw: unknown): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

export function sanitizeHistory(raw: unknown): ExamHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, ExamHistoryItem>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const score = Number(entry.score);
    const total = Number(entry.total);
    const durationSec = Number(entry.durationSec);
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    if (!Number.isFinite(score) || !Number.isFinite(total) || !Number.isFinite(durationSec) || !date) continue;
    const rawPredicted = entry.predictedScore !== undefined && entry.predictedScore !== null ? Number(entry.predictedScore) : NaN;
    const predictedScore = Number.isFinite(rawPredicted) && rawPredicted >= 0
      ? Math.round(rawPredicted * 100) / 100
      : undefined;
    const guessedIds = sanitizePositiveIntList(entry.guessedIds);
    const wrongIds = sanitizePositiveIntList(entry.wrongIds);
    const typeStats = sanitizeTypeStats(entry.typeStats);
    const aiDiagnosis = sanitizeAiDiagnosis(entry.aiDiagnosis);
    const mode = entry.mode === 'exam' || entry.mode === 'practice' ? entry.mode : undefined;

    const item: ExamHistoryItem = {
      score: Math.max(0, score),
      total: Math.max(0, total),
      durationSec: Math.max(0, Math.round(durationSec)),
      date,
      ...(mode ? { mode } : {}),
      ...(predictedScore !== undefined ? { predictedScore } : {}),
      ...(guessedIds.length > 0 ? { guessedIds } : {}),
      ...(wrongIds.length > 0 ? { wrongIds } : {}),
      ...(typeStats ? { typeStats } : {}),
      ...(aiDiagnosis ? { aiDiagnosis } : {}),
    };
    const dedupKey = `${item.date}|${item.score}|${item.total}|${item.durationSec}`;
    const existing = byKey.get(dedupKey);
    if (existing) {
      // Preserve predictedScore immutably once recorded while allowing later aiDiagnosis attachment.
      const mergedPredicted = existing.predictedScore ?? item.predictedScore;
      const mergedMode = existing.mode ?? item.mode;
      const mergedGuessed = existing.guessedIds ?? item.guessedIds;
      const mergedWrong = existing.wrongIds ?? item.wrongIds;
      const mergedStats = existing.typeStats ?? item.typeStats;
      const mergedDiagnosis = item.aiDiagnosis ?? existing.aiDiagnosis;
      byKey.set(dedupKey, {
        score: existing.score,
        total: existing.total,
        durationSec: existing.durationSec,
        date: existing.date,
        ...(mergedMode ? { mode: mergedMode } : {}),
        ...(mergedPredicted !== undefined ? { predictedScore: mergedPredicted } : {}),
        ...(mergedGuessed?.length ? { guessedIds: mergedGuessed } : {}),
        ...(mergedWrong?.length ? { wrongIds: mergedWrong } : {}),
        ...(mergedStats ? { typeStats: mergedStats } : {}),
        ...(mergedDiagnosis ? { aiDiagnosis: mergedDiagnosis } : {}),
      });
    } else {
      byKey.set(dedupKey, item);
    }
  }
  const sorted = [...byKey.values()].sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
  return sorted.slice(-MAX_HISTORY_ITEMS);
}

function sanitizeWebState(raw: unknown): WebPaperExtraState | undefined {
  if (!isRecord(raw)) return undefined;
  const out: WebPaperExtraState = {};
  if (raw.mode === 'practice' || raw.mode === 'exam') out.mode = raw.mode;
  if (typeof raw.lang === 'string' && raw.lang.trim()) out.lang = raw.lang.trim().slice(0, 16);
  if (isRecord(raw.exam)) {
    const exam = sanitizeStringRecord(raw.exam);
    if (Object.keys(exam).length > 0) out.exam = exam;
  }
  if (typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) && raw.startedAt >= 0) {
    out.startedAt = raw.startedAt;
  }
  if (raw.result !== undefined && raw.result !== null) out.result = raw.result;
  return Object.keys(out).length > 0 ? out : undefined;
}

function assertSizeWithinLimit(progress: CanonicalPaperProgress): string {
  const serialized = JSON.stringify(progress);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PROGRESS_BYTES) {
    throw new ProgressTooLargeError();
  }
  return serialized;
}

export function sanitizePaperProgress(raw: unknown, fallbackUpdatedAt = Date.now()): CanonicalPaperProgress {
  const obj = isRecord(raw) ? raw : {};
  const rawUpdatedAt = Number(obj.updatedAt);
  const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
    ? Math.floor(rawUpdatedAt)
    : Math.max(1, Math.floor(fallbackUpdatedAt));

  const lastPracticeQuestionId = sanitizePositiveInt(obj.lastPracticeQuestionId);
  const pendingMultipleChoices = isRecord(obj.pendingMultipleChoices)
    ? sanitizeStringRecord(obj.pendingMultipleChoices)
    : undefined;
  const session = isRecord(obj.session) && Object.keys(obj.session).length > 0 ? obj.session : undefined;
  const webState = sanitizeWebState(obj.webState);

  const wrongIds = sanitizePositiveIntList(obj.wrongIds);
  const wrongSet = new Set(wrongIds);
  const guessedIds = sanitizePositiveIntList(obj.guessedIds);
  const resolvedWrongIds = sanitizePositiveIntList(obj.resolvedWrongIds).filter((id) => !wrongSet.has(id));
  const reviewDueAt = sanitizeReviewDueAt(obj.reviewDueAt);

  const sanitized: CanonicalPaperProgress = {
    answers: sanitizeStringRecord(obj.answers),
    drafts: sanitizeStringRecord(obj.drafts),
    starred: sanitizePositiveIntList(obj.starred),
    wrongIds,
    ...(guessedIds.length > 0 ? { guessedIds } : {}),
    ...(resolvedWrongIds.length > 0 ? { resolvedWrongIds } : {}),
    ...(reviewDueAt !== undefined && wrongIds.length > 0 ? { reviewDueAt } : {}),
    history: sanitizeHistory(obj.history),
    ...(lastPracticeQuestionId !== undefined ? { lastPracticeQuestionId } : {}),
    ...(pendingMultipleChoices && Object.keys(pendingMultipleChoices).length > 0 ? { pendingMultipleChoices } : {}),
    ...(session ? { session } : {}),
    ...(webState ? { webState } : {}),
    updatedAt,
  };

  assertSizeWithinLimit(sanitized);
  return sanitized;
}

export function summarizePaperProgress(progress: CanonicalPaperProgress): PaperProgressSummary {
  const answered = Object.values(progress.answers).filter((value) => typeof value === 'string' && value.trim().length > 0).length;
  let maxExamAt = 0;
  for (const item of progress.history) {
    const parsed = Date.parse(item.date);
    if (Number.isFinite(parsed) && parsed > maxExamAt) maxExamAt = parsed;
  }
  return {
    answered,
    wrong: progress.wrongIds.length,
    starred: progress.starred.length,
    lastExamAt: maxExamAt > 0 ? maxExamAt : null,
  };
}

function mergeStringRecords(older: Record<string, string>, newer: Record<string, string>): Record<string, string> {
  return { ...older, ...newer };
}

export function mergePaperProgress(a: CanonicalPaperProgress, b: CanonicalPaperProgress): CanonicalPaperProgress {
  const [older, newer] = a.updatedAt <= b.updatedAt ? [a, b] : [b, a];
  const pendingMultipleChoices = older.pendingMultipleChoices || newer.pendingMultipleChoices
    ? mergeStringRecords(older.pendingMultipleChoices ?? {}, newer.pendingMultipleChoices ?? {})
    : undefined;
  const lastPracticeQuestionId = newer.lastPracticeQuestionId ?? older.lastPracticeQuestionId;
  const session = newer.session ?? older.session;
  const webState = newer.webState ?? older.webState;

  const newerWrongSet = new Set(newer.wrongIds);
  const resolvedWrongIds = sanitizePositiveIntList([
    ...(older.resolvedWrongIds ?? []),
    ...(newer.resolvedWrongIds ?? []),
  ]).filter((id) => !newerWrongSet.has(id));
  const resolvedSet = new Set(resolvedWrongIds);
  const wrongIds = sanitizePositiveIntList([...older.wrongIds, ...newer.wrongIds]).filter(
    (id) => !resolvedSet.has(id),
  );
  const guessedIds = sanitizePositiveIntList(
    newer.guessedIds !== undefined ? newer.guessedIds : (older.guessedIds ?? []),
  );
  const reviewDueAt = wrongIds.length > 0 ? (newer.reviewDueAt ?? older.reviewDueAt) : undefined;

  const merged: CanonicalPaperProgress = {
    answers: mergeStringRecords(older.answers, newer.answers),
    drafts: mergeStringRecords(older.drafts, newer.drafts),
    starred: sanitizePositiveIntList([...older.starred, ...newer.starred]),
    wrongIds,
    ...(guessedIds.length > 0 ? { guessedIds } : {}),
    ...(resolvedWrongIds.length > 0 ? { resolvedWrongIds } : {}),
    ...(reviewDueAt !== undefined ? { reviewDueAt } : {}),
    history: sanitizeHistory([...older.history, ...newer.history]),
    ...(lastPracticeQuestionId !== undefined ? { lastPracticeQuestionId } : {}),
    ...(pendingMultipleChoices && Object.keys(pendingMultipleChoices).length > 0 ? { pendingMultipleChoices } : {}),
    ...(session ? { session } : {}),
    ...(webState ? { webState } : {}),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  };

  assertSizeWithinLimit(merged);
  return merged;
}

type ProgressRow = {
  paperId: string;
  stateJson: string;
  answeredCount: number;
  wrongCount: number;
  starredCount: number;
  lastExamAt: number | null;
  updatedAt: number;
};

function rowToItem(row: ProgressRow): SyncedPaperProgressItem | null {
  try {
    const parsed = JSON.parse(row.stateJson);
    const progress = sanitizePaperProgress(parsed, row.updatedAt);
    progress.updatedAt = row.updatedAt;
    return {
      paperId: row.paperId,
      progress,
      summary: {
        answered: row.answeredCount,
        wrong: row.wrongCount,
        starred: row.starredCount,
        lastExamAt: row.lastExamAt ?? null,
      },
      updatedAt: row.updatedAt,
    };
  } catch {
    return null;
  }
}

function writeRow(userId: string, paperId: string, progress: CanonicalPaperProgress, authoritativeUpdatedAt: number): SyncedPaperProgressItem {
  const db = getScopedDb();
  const withTimestamp: CanonicalPaperProgress = { ...progress, updatedAt: authoritativeUpdatedAt };
  const serialized = assertSizeWithinLimit(withTimestamp);
  const summary = summarizePaperProgress(withTimestamp);

  db.prepare(`
    INSERT INTO user_paper_progress (
      user_id, paper_id, state_json, answered_count, wrong_count, starred_count, last_exam_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, paper_id) DO UPDATE SET
      state_json = excluded.state_json,
      answered_count = excluded.answered_count,
      wrong_count = excluded.wrong_count,
      starred_count = excluded.starred_count,
      last_exam_at = excluded.last_exam_at,
      updated_at = excluded.updated_at
  `).run(
    userId,
    paperId,
    serialized,
    summary.answered,
    summary.wrong,
    summary.starred,
    summary.lastExamAt,
    authoritativeUpdatedAt,
  );

  return {
    paperId,
    progress: withTimestamp,
    summary,
    updatedAt: authoritativeUpdatedAt,
  };
}

export function listUserPaperProgress(userId: string, limit = 100): SyncedPaperProgressItem[] {
  const db = getScopedDb();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = db.prepare<[string, number], ProgressRow>(`
    SELECT
      paper_id AS paperId,
      state_json AS stateJson,
      answered_count AS answeredCount,
      wrong_count AS wrongCount,
      starred_count AS starredCount,
      last_exam_at AS lastExamAt,
      updated_at AS updatedAt
    FROM user_paper_progress
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(userId, safeLimit);

  return rows.map(rowToItem).filter((item): item is SyncedPaperProgressItem => item !== null);
}

export function getUserPaperProgress(userId: string, paperId: string): SyncedPaperProgressItem | null {
  const validPaperId = assertValidPaperId(paperId);
  const db = getScopedDb();
  const row = db.prepare<[string, string], ProgressRow>(`
    SELECT
      paper_id AS paperId,
      state_json AS stateJson,
      answered_count AS answeredCount,
      wrong_count AS wrongCount,
      starred_count AS starredCount,
      last_exam_at AS lastExamAt,
      updated_at AS updatedAt
    FROM user_paper_progress
    WHERE user_id = ? AND paper_id = ?
  `).get(userId, validPaperId);
  return row ? rowToItem(row) : null;
}

function preserveRecordedPredictions(existing: ExamHistoryItem[], incoming: ExamHistoryItem[]): ExamHistoryItem[] {
  if (!existing.length || !incoming.length) return incoming;
  const recorded = new Map<string, number>();
  for (const item of existing) {
    if (item.predictedScore !== undefined) {
      recorded.set(`${item.date}|${item.score}|${item.total}|${item.durationSec}`, item.predictedScore);
    }
  }
  if (!recorded.size) return incoming;
  return incoming.map((item) => {
    const prev = recorded.get(`${item.date}|${item.score}|${item.total}|${item.durationSec}`);
    return prev !== undefined ? { ...item, predictedScore: prev } : item;
  });
}

export function upsertUserPaperProgress(
  userId: string,
  paperId: string,
  rawProgress: unknown,
  options?: { mode?: 'replace' | 'merge'; baseUpdatedAt?: number | null },
): SyncedPaperProgressItem {
  const validPaperId = assertValidPaperId(paperId);
  const mode = options?.mode === 'merge' ? 'merge' : 'replace';
  const baseUpdatedAt = typeof options?.baseUpdatedAt === 'number' && Number.isFinite(options.baseUpdatedAt)
    ? options.baseUpdatedAt
    : null;
  const db = getScopedDb();

  return db.transaction(() => {
    const existing = getUserPaperProgress(userId, validPaperId);
    const incoming = sanitizePaperProgress(rawProgress);

    let next = incoming;
    if (existing) {
      if (mode === 'merge' || (baseUpdatedAt !== null && existing.updatedAt > baseUpdatedAt)) {
        next = mergePaperProgress(incoming, existing.progress);
      } else {
        next = {
          ...incoming,
          history: preserveRecordedPredictions(existing.progress.history, incoming.history),
        };
      }
    }

    const authoritativeUpdatedAt = Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1);
    return writeRow(userId, validPaperId, next, authoritativeUpdatedAt);
  })();
}

export function syncUserPaperProgressBatch(
  userId: string,
  items: Array<{ paperId: string; progress: unknown; dirty?: boolean; baseUpdatedAt?: number | null }>,
): SyncedPaperProgressItem[] {
  if (items.length > MAX_SYNC_BATCH_ITEMS) {
    throw new Error(`Too many sync items (max ${MAX_SYNC_BATCH_ITEMS})`);
  }
  const db = getScopedDb();

  return db.transaction(() => {
    const now = Date.now();
    for (const entry of items) {
      const validPaperId = assertValidPaperId(entry.paperId);
      const existing = getUserPaperProgress(userId, validPaperId);
      const incoming = sanitizePaperProgress(entry.progress);
      const baseUpdatedAt = typeof entry.baseUpdatedAt === 'number' && Number.isFinite(entry.baseUpdatedAt)
        ? entry.baseUpdatedAt
        : null;

      if (!existing) {
        const authoritativeUpdatedAt = Math.max(now, incoming.updatedAt);
        writeRow(userId, validPaperId, incoming, authoritativeUpdatedAt);
        continue;
      }

      if (entry.dirty === true) {
        const next = baseUpdatedAt !== null && baseUpdatedAt === existing.updatedAt
          ? {
              ...incoming,
              history: preserveRecordedPredictions(existing.progress.history, incoming.history),
            }
          : mergePaperProgress(incoming, existing.progress);
        const authoritativeUpdatedAt = Math.max(now, existing.updatedAt + 1);
        writeRow(userId, validPaperId, next, authoritativeUpdatedAt);
      }
    }

    return listUserPaperProgress(userId, MAX_SYNC_BATCH_ITEMS);
  })();
}
