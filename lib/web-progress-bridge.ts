import type { CanonicalPaperProgress } from './study-sync';

export interface WebRawPaperState {
  mode?: 'practice' | 'exam';
  lang?: string;
  practice?: Record<string, string>;
  exam?: Record<string, string>;
  drafts?: Record<string, string>;
  stars?: number[];
  wrong?: number[];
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

  return {
    answers: toStringRecord(raw.practice),
    drafts: toStringRecord(raw.drafts),
    starred: toIntList(raw.stars),
    wrongIds: toIntList(raw.wrong),
    history: Array.isArray(base?.history) ? base.history : [],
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
