import type { CanonicalPaperProgress, ExamAiDiagnosis, ExamHistoryItem, ExamTypeStat } from './study-sync';

export interface WebRawPaperState {
  mode?: 'practice' | 'exam';
  lang?: string;
  practice?: Record<string, string>;
  exam?: Record<string, string>;
  drafts?: Record<string, string>;
  stars?: number[];
  wrong?: number[];
  guessed?: number[];
  resolvedWrong?: number[];
  reviewDueAt?: number;
  history?: ExamHistoryItem[];
  startedAt?: number;
  result?: unknown;
}

interface LocalSyncMeta {
  syncedAt?: number;
  updatedAt?: number;
}

const SYNC_META_PREFIX = 'tpaper:sync-meta:v1:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toStringRecord(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmed = key.trim();
    if (!trimmed) continue;
    if (typeof value === 'string' && value.length > 0) {
      result[trimmed] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[trimmed] = String(value);
    }
  }
  return result;
}

function toIntList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<number>();
  for (const item of raw) {
    const n = typeof item === 'number' ? item : typeof item === 'string' && /^\d+$/.test(item.trim()) ? Number(item.trim()) : NaN;
    if (Number.isInteger(n) && n > 0) unique.add(n);
  }
  return [...unique].sort((a, b) => a - b);
}

function sanitizeWebHistory(raw: unknown): ExamHistoryItem[] {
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
    const predictedScore = Number.isFinite(rawPredicted) && rawPredicted >= 0 ? Math.round(rawPredicted * 100) / 100 : undefined;
    const guessedIds = toIntList(entry.guessedIds);
    const wrongIds = toIntList(entry.wrongIds);
    let typeStats: Record<string, ExamTypeStat> | undefined;
    if (isRecord(entry.typeStats)) {
      const stats: Record<string, ExamTypeStat> = {};
      for (const [k, v] of Object.entries(entry.typeStats)) {
        const key = k.trim().slice(0, 32);
        if (!key || !isRecord(v)) continue;
        const e = Number(v.earned), t = Number(v.total), c = Number(v.count);
        if (Number.isFinite(e) && Number.isFinite(t) && Number.isFinite(c)) {
          stats[key] = { earned: Math.max(0, Math.round(e * 100) / 100), total: Math.max(0, Math.round(t * 100) / 100), count: Math.max(0, Math.round(c)) };
        }
      }
      if (Object.keys(stats).length > 0) typeStats = stats;
    }
    let aiDiagnosis: ExamAiDiagnosis | undefined;
    if (isRecord(entry.aiDiagnosis)) {
      const summary = typeof entry.aiDiagnosis.summary === 'string' ? entry.aiDiagnosis.summary.trim().slice(0, 600) : '';
      const actions = Array.isArray(entry.aiDiagnosis.actions)
        ? entry.aiDiagnosis.actions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim().slice(0, 240)).slice(0, 6)
        : [];
      const traps = Array.isArray(entry.aiDiagnosis.traps)
        ? entry.aiDiagnosis.traps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim().slice(0, 240)).slice(0, 6)
        : [];
      const generatedAt = typeof entry.aiDiagnosis.generatedAt === 'string' && entry.aiDiagnosis.generatedAt.trim()
        ? entry.aiDiagnosis.generatedAt.trim().slice(0, 48)
        : new Date().toISOString();
      if (summary || actions.length > 0) aiDiagnosis = { summary, actions, traps, generatedAt };
    }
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
    const key = `${item.date}|${item.score}|${item.total}|${item.durationSec}`;
    const prev = byKey.get(key);
    byKey.set(key, prev ? {
      score: prev.score,
      total: prev.total,
      durationSec: prev.durationSec,
      date: prev.date,
      ...((prev.mode ?? item.mode) ? { mode: prev.mode ?? item.mode } : {}),
      ...((prev.predictedScore ?? item.predictedScore) !== undefined ? { predictedScore: prev.predictedScore ?? item.predictedScore } : {}),
      ...((prev.guessedIds ?? item.guessedIds)?.length ? { guessedIds: prev.guessedIds ?? item.guessedIds } : {}),
      ...((prev.wrongIds ?? item.wrongIds)?.length ? { wrongIds: prev.wrongIds ?? item.wrongIds } : {}),
      ...((prev.typeStats ?? item.typeStats) ? { typeStats: prev.typeStats ?? item.typeStats } : {}),
      ...((item.aiDiagnosis ?? prev.aiDiagnosis) ? { aiDiagnosis: item.aiDiagnosis ?? prev.aiDiagnosis } : {}),
    } : item);
  }
  return [...byKey.values()].sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0)).slice(-50);
}

function parseLocalJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed as T;
  } catch {
    return null;
  }
}

export function webStateJsonToCanonical(
  rawJson: string,
  base?: CanonicalPaperProgress | null,
  updatedAt = Date.now(),
): CanonicalPaperProgress {
  const parsed = parseLocalJson<WebRawPaperState>(rawJson);
  const raw = isRecord(parsed) ? parsed : {};
  const examMap = toStringRecord(raw.exam);
  const webState: NonNullable<CanonicalPaperProgress['webState']> = {
    mode: raw.mode === 'exam' ? 'exam' : 'practice',
    ...(typeof raw.lang === 'string' && raw.lang.trim() ? { lang: raw.lang.trim() } : {}),
    ...(Object.keys(examMap).length > 0 ? { exam: examMap } : {}),
    ...(typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) && raw.startedAt > 0
      ? { startedAt: raw.startedAt }
      : {}),
    ...(raw.result !== undefined && raw.result !== null ? { result: raw.result } : {}),
  };

  const wrongIds = toIntList(raw.wrong);
  const wrongSet = new Set(wrongIds);
  const guessedIds = raw.guessed !== undefined ? toIntList(raw.guessed) : (base?.guessedIds ?? []);
  const resolvedWrongIds = (
    raw.resolvedWrong !== undefined ? toIntList(raw.resolvedWrong) : (base?.resolvedWrongIds ?? [])
  ).filter((id) => !wrongSet.has(id));
  const rawDue = typeof raw.reviewDueAt === 'number' && Number.isFinite(raw.reviewDueAt) && raw.reviewDueAt > 0
    ? Math.floor(raw.reviewDueAt)
    : base?.reviewDueAt;
  const history = Array.isArray(raw.history)
    ? sanitizeWebHistory([...(Array.isArray(base?.history) ? base.history : []), ...raw.history])
    : (Array.isArray(base?.history) ? base.history : []);

  return {
    answers: toStringRecord(raw.practice),
    drafts: toStringRecord(raw.drafts),
    starred: toIntList(raw.stars),
    wrongIds,
    ...(guessedIds.length > 0 ? { guessedIds } : {}),
    ...(resolvedWrongIds.length > 0 ? { resolvedWrongIds } : {}),
    ...(rawDue !== undefined && wrongIds.length > 0 ? { reviewDueAt: rawDue } : {}),
    history,
    ...(base?.lastPracticeQuestionId ? { lastPracticeQuestionId: base.lastPracticeQuestionId } : {}),
    ...(base?.pendingMultipleChoices ? { pendingMultipleChoices: base.pendingMultipleChoices } : {}),
    ...(base?.session ? { session: base.session } : {}),
    webState,
    updatedAt,
  };
}

export function canonicalToWebStateJson(
  canonical: CanonicalPaperProgress,
  existingRawJson?: string | null,
): string {
  const existing = parseLocalJson<WebRawPaperState>(existingRawJson ?? null);
  const existingObj = isRecord(existing) ? existing : {};
  const webState = canonical.webState;

  const payload: WebRawPaperState = {
    mode: webState?.mode ?? (existingObj.mode === 'exam' ? 'exam' : 'practice'),
    ...(webState?.lang
      ? { lang: webState.lang }
      : typeof existingObj.lang === 'string'
        ? { lang: existingObj.lang }
        : {}),
    practice: { ...canonical.answers },
    exam: webState?.exam ?? toStringRecord(existingObj.exam),
    drafts: { ...canonical.drafts },
    stars: [...canonical.starred],
    wrong: [...canonical.wrongIds],
    ...(canonical.guessedIds?.length ? { guessed: [...canonical.guessedIds] } : {}),
    ...(canonical.resolvedWrongIds?.length ? { resolvedWrong: [...canonical.resolvedWrongIds] } : {}),
    ...(canonical.reviewDueAt && canonical.wrongIds.length > 0 ? { reviewDueAt: canonical.reviewDueAt } : {}),
    ...(canonical.history.length > 0 ? { history: canonical.history } : {}),
    startedAt: webState?.startedAt ?? (typeof existingObj.startedAt === 'number' ? existingObj.startedAt : 0),
    result: webState?.result !== undefined ? webState.result : (existingObj.result ?? null),
  };

  return JSON.stringify(payload);
}

function readSyncMeta(paperId: string): LocalSyncMeta {
  try {
    const parsed = parseLocalJson<LocalSyncMeta>(localStorage.getItem(SYNC_META_PREFIX + paperId));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeSyncMeta(paperId: string, meta: LocalSyncMeta) {
  try {
    localStorage.setItem(SYNC_META_PREFIX + paperId, JSON.stringify(meta));
  } catch {}
}

export function createWebPaperSyncController(
  paperId: string,
  storageKey: string,
  onRemoteHydrated: (webStateJson: string) => void,
) {
  let baseProgress: CanonicalPaperProgress | null = null;
  let lastSyncedAt: number | null = null;
  let pendingRawJson: string | null = null;
  let debounceTimer: number | null = null;
  let destroyed = false;

  const clearTimer = () => {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  async function pushToCloud(rawJson: string, options?: { mode?: 'replace' | 'merge'; keepalive?: boolean }) {
    const canonical = webStateJsonToCanonical(rawJson, baseProgress, Date.now());
    const response = await fetch(`/api/me/progress/${encodeURIComponent(paperId)}`, {
      method: 'PUT',
      credentials: 'include',
      keepalive: options?.keepalive === true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        progress: canonical,
        mode: options?.mode ?? 'replace',
        baseUpdatedAt: lastSyncedAt,
      }),
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    const item = data?.item as { progress?: CanonicalPaperProgress; updatedAt?: number } | undefined;
    if (!item?.progress) return null;
    baseProgress = item.progress;
    lastSyncedAt = typeof item.updatedAt === 'number' ? item.updatedAt : item.progress.updatedAt;
    writeSyncMeta(paperId, { syncedAt: lastSyncedAt, updatedAt: lastSyncedAt });
    return item.progress;
  }

  async function hydrate() {
    if (destroyed) return;
    let localRaw: string | null = null;
    try {
      localRaw = localStorage.getItem(storageKey);
    } catch {}
    const meta = readSyncMeta(paperId);
    if (typeof meta.syncedAt === 'number') lastSyncedAt = meta.syncedAt;

    try {
      const response = await fetch(`/api/me/progress/${encodeURIComponent(paperId)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok || destroyed) return;
      const data = await response.json().catch(() => null);
      const remoteItem = data?.item as { progress?: CanonicalPaperProgress; updatedAt?: number } | null | undefined;
      const remote = remoteItem?.progress ?? null;
      const remoteUpdatedAt = remoteItem?.updatedAt ?? remote?.updatedAt ?? 0;

      if (remote && !localRaw) {
        baseProgress = remote;
        lastSyncedAt = remoteUpdatedAt;
        const hydratedJson = canonicalToWebStateJson(remote, null);
        try { localStorage.setItem(storageKey, hydratedJson); } catch {}
        writeSyncMeta(paperId, { syncedAt: remoteUpdatedAt, updatedAt: remoteUpdatedAt });
        if (!destroyed) onRemoteHydrated(hydratedJson);
        return;
      }

      if (!remote && localRaw) {
        await pushToCloud(localRaw, { mode: 'replace' });
        return;
      }

      if (remote && localRaw) {
        baseProgress = remote;
        const localUpdatedAt = typeof meta.updatedAt === 'number' ? meta.updatedAt : 0;
        const localSyncedAt = typeof meta.syncedAt === 'number' ? meta.syncedAt : 0;
        const hasLocalUnsynced = localUpdatedAt === 0 || localUpdatedAt > localSyncedAt;

        if (!hasLocalUnsynced && remoteUpdatedAt > localSyncedAt) {
          lastSyncedAt = remoteUpdatedAt;
          const hydratedJson = canonicalToWebStateJson(remote, localRaw);
          try { localStorage.setItem(storageKey, hydratedJson); } catch {}
          writeSyncMeta(paperId, { syncedAt: remoteUpdatedAt, updatedAt: remoteUpdatedAt });
          if (!destroyed) onRemoteHydrated(hydratedJson);
          return;
        }

        if (hasLocalUnsynced && remoteUpdatedAt !== localSyncedAt) {
          const merged = await pushToCloud(localRaw, { mode: 'merge' });
          if (merged && !destroyed) {
            const mergedJson = canonicalToWebStateJson(merged, localRaw);
            try { localStorage.setItem(storageKey, mergedJson); } catch {}
            onRemoteHydrated(mergedJson);
          }
          return;
        }

        if (hasLocalUnsynced) {
          await pushToCloud(localRaw, { mode: 'replace' });
        }
      }
    } catch {
      // Unauthenticated or offline; keep localStorage working seamlessly.
    }
  }

  function saveLocalAndScheduleSync(webStateJson: string) {
    try { localStorage.setItem(storageKey, webStateJson); } catch {}
    const now = Date.now();
    writeSyncMeta(paperId, { syncedAt: lastSyncedAt ?? undefined, updatedAt: now });
    pendingRawJson = webStateJson;
    clearTimer();
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      const raw = pendingRawJson;
      pendingRawJson = null;
      if (raw && !destroyed) {
        void pushToCloud(raw, { mode: 'replace' }).catch(() => {});
      }
    }, 1200);
  }

  function flush() {
    clearTimer();
    const raw = pendingRawJson;
    pendingRawJson = null;
    if (!raw) return;
    void pushToCloud(raw, { mode: 'replace', keepalive: true }).catch(() => {});
  }

  function destroy() {
    flush();
    destroyed = true;
  }

  return {
    hydrate,
    saveLocalAndScheduleSync,
    flush,
    destroy,
  };
}
