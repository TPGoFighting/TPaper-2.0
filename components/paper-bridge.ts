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
  let result: unknown;
  try {
    const response = await fetch('/api/papers/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message.payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    });
    result = await response.json();
  } catch {
    result = { success: false, error: '评分服务暂时不可用，请稍后重试' };
  }
  if (!signal.aborted) {
    frame.postMessage({ type: 'TPAPER_GRADE_RESULT', id: message.id, result }, '*');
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
