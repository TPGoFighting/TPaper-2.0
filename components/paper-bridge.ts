export interface PolledJob {
  id: string;
  fileName?: string;
  status: 'uploaded' | 'parsing' | 'understanding' | 'designing' | 'generating' | 'verifying' | 'repairing' | 'ready' | 'failed';
  mode?: string;
  progressPercent?: number;
  liveActivity?: string;
  paperId?: string;
  paper?: any;
  error?: string;
}

export async function handleGradeBridgeRequest(
  frame: Window,
  message: { id: number; payload?: unknown },
  signal: AbortSignal,
) {
  const unavailable = { success: false, error: '评分服务暂时不可用，请稍后重试' };
  let result: unknown = unavailable;
  for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
    let retryable: boolean;
    try {
      const response = await fetch('/api/papers/grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message.payload),
        signal: AbortSignal.any([signal, AbortSignal.timeout(135_000)]),
      });
      const body = await response.json().catch(() => unavailable);
      result = body;
      retryable = [429, 502, 503, 504].includes(response.status) || body?.retryable === true;
    } catch {
      result = unavailable;
      retryable = true;
    }
    if (!retryable || attempt === 1 || signal.aborted) break;

    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, 800);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
  if (!signal.aborted) {
    frame.postMessage({ type: 'TPAPER_GRADE_RESULT', id: message.id, result }, '*');
  }
}

const SAFE_BRIDGE_ID = /^[a-zA-Z0-9._-]{1,128}$/;

export function isSafePaperRouteId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_BRIDGE_ID.test(value);
}

export async function handleApiBridgeRequest(
  frame: Window,
  message: { id: number; action?: unknown; payload?: unknown },
  signal: AbortSignal,
) {
  let ok = false;
  let status = 0;
  let data: unknown = { success: false, error: '请求不受支持' };
  try {
    let response: Response | null = null;
    if (message.action === 'diagnose') {
      response = await fetch('/api/papers/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message.payload ?? {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
    } else if (message.action === 'mock') {
      response = await fetch('/api/papers/mock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message.payload ?? {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
    } else if (message.action === 'status') {
      const jobId = (message.payload as { jobId?: unknown } | null)?.jobId;
      if (isSafePaperRouteId(jobId)) {
        response = await fetch(`/api/papers/status/${encodeURIComponent(jobId)}`, {
          cache: 'no-store',
          signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        });
      }
    }
    if (response) {
      ok = response.ok;
      status = response.status;
      data = await response.json().catch(() => ({ success: false, error: '服务返回格式异常' }));
    }
  } catch {
    data = { success: false, error: '服务暂时不可用，请稍后重试' };
  }
  if (!signal.aborted) {
    frame.postMessage({ type: 'TPAPER_API_RESULT', id: message.id, ok, status, data }, '*');
  }
}

export function downloadHtmlArtifact(html: string, filename: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function pollPaperJob({
  jobId,
  signal,
  intervalMs = 2500,
  maxAttempts = 360,
  timeoutMessage = '生成任务超时，请稍后查看',
  ignoreTransientErrors = true,
  onUpdate,
}: {
  jobId: string;
  signal: AbortSignal;
  intervalMs?: number;
  maxAttempts?: number;
  timeoutMessage?: string;
  ignoreTransientErrors?: boolean;
  onUpdate: (job: PolledJob) => boolean | void;
}): Promise<void> {
  const pollingSignal = AbortSignal.any([signal, AbortSignal.timeout(intervalMs * maxAttempts)]);
  for (let i = 0; i < maxAttempts && !pollingSignal.aborted; i++) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, intervalMs));
    if (pollingSignal.aborted) return;
    let job: PolledJob | undefined;
    try {
      const response = await fetch(`/api/papers/status/${encodeURIComponent(jobId)}`, {
        cache: 'no-store',
        signal: AbortSignal.any([pollingSignal, AbortSignal.timeout(25_000)]),
      });
      if (response.ok) {
        const data = await response.json().catch(() => null);
        if (data?.success && data.job) job = data.job;
      }
    } catch (error) {
      if (!ignoreTransientErrors) throw error;
      continue;
    }
    if (!job || pollingSignal.aborted) continue;
    if (onUpdate(job) === true) return;
  }
  if (!signal.aborted) throw new Error(timeoutMessage);
}
