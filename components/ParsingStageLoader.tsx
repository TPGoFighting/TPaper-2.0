'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import { MascotInteractive } from './MascotInteractive';

type MascotState = ComponentProps<typeof MascotInteractive>['state'];

interface ParsingStageLoaderProps {
  title: string;
  activity: string;
  progress: number;
  status: 'running' | 'ready' | 'error';
  mascotState: MascotState;
  compact?: boolean;
}

function ElapsedLabel({ percent }: { percent: number }) {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="shrink-0 tabular-nums">
      {elapsedSec > 0 ? `${elapsedSec}s · ` : ''}{percent}%
    </span>
  );
}

export function ParsingStageLoader({
  title,
  activity,
  progress,
  status,
  mascotState,
  compact = false,
}: ParsingStageLoaderProps) {
  const clamped = status === 'ready' ? 100 : Math.min(100, Math.max(0, Math.round(progress)));
  const running = status === 'running';
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  const mascot = reducedMotion || status === 'error'
    ? <MascotInteractive state={mascotState} size="sm" showSpeech={false} />
    : <img src={running ? '/brand/mascot-parsing.webp' : '/brand/mascot-ready.webp'} alt="" width={64} height={64} className="size-16 object-contain" />;

  const accentBar = status === 'ready'
    ? 'bg-emerald-600'
    : status === 'error'
      ? 'bg-red-600'
      : 'bg-blue-accent';

  if (compact) {
    return (
      <div className="relative overflow-hidden rounded-xl border border-blue-200/80 bg-blue-50/70 p-3">
        {running && (
          <div
            aria-hidden="true"
            className="tp-scan-beam pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-blue-400/20 to-transparent"
          />
        )}
        <div className="relative flex items-center gap-2.5">
          <div className="relative shrink-0 scale-90">
            {mascot}
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-blue-900">
              <span className="truncate">{activity || '正在生成模拟卷…'}</span>
              <span className="text-blue-700">
                {running ? <ElapsedLabel percent={clamped} /> : `${clamped}%`}
              </span>
            </div>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-blue-100">
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-300 ease-out ${accentBar}`}
                style={{ transform: `scaleX(${clamped / 100})` }}
              />
              {running && clamped > 0 && clamped < 100 && (
                <div
                  aria-hidden="true"
                  className="tp-bar-shimmer pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/75 to-transparent"
                />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative mb-4 overflow-hidden rounded-2xl border border-slate-200/90 bg-gradient-to-br from-sky-50/75 via-white to-blue-50/40 p-4">
      {running && (
        <div
          aria-hidden="true"
          className="tp-scan-beam pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-blue-500/14 via-sky-400/8 to-transparent"
        />
      )}
      <div className="relative flex items-center gap-4">
        <div className="relative flex shrink-0 items-center justify-center rounded-xl bg-white/85 p-1 shadow-sm ring-1 ring-slate-200/70">
          {running && (
            <span
              aria-hidden="true"
              className="tp-ring-pulse pointer-events-none absolute inset-0 rounded-xl border border-blue-400/70"
            />
          )}
          {mascot}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate font-semibold text-ink" title={title}>{title}</h2>
            {running && (
              <span className="shrink-0 text-xs font-semibold text-blue-700">
                <ElapsedLabel percent={clamped} />
              </span>
            )}
          </div>
          <p role="status" className="mt-1 truncate text-sm text-slate-600">
            {status === 'ready'
              ? '试卷已就绪'
              : status === 'error'
                ? '转换未完成'
                : activity || `正在处理 · ${clamped}%`}
          </p>
          <div className="relative mt-2.5 h-1.5 overflow-hidden rounded-full bg-blue-100/90">
            <div
              className={`h-full w-full origin-left rounded-full transition-transform duration-300 ease-out ${accentBar}`}
              style={{ transform: `scaleX(${clamped / 100})` }}
            />
            {running && clamped > 0 && clamped < 100 && (
              <div
                aria-hidden="true"
                className="tp-bar-shimmer pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/80 to-transparent"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
