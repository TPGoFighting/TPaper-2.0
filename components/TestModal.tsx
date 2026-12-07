'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Check, Download, ExternalLink, Link2, X } from 'lucide-react';
import { generateStandaloneTestHtml } from '@/lib/html-generator';
import { createWebPaperSyncController } from '@/lib/web-progress-bridge';
import { SAMPLE_PAPERS } from '@/lib/sample-papers';
import type { SamplePaper } from '@/lib/sample-papers';
import { downloadHtmlArtifact, handleApiBridgeRequest, handleGradeBridgeRequest, isSafePaperRouteId } from './paper-bridge';

interface TestModalProps {
  paperId: string;
  customPaper?: SamplePaper;
  onClose: () => void;
}

const actionClass = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40';
const brandColors = ['#2563EB', '#10B981', '#EA580C', '#EAB308', '#0F172A'];

export function TestModal({ paperId, customPaper, onClose }: TestModalProps) {
  const [fetched, setFetched] = useState<SamplePaper>();
  const [fetchedCustomHtml, setFetchedCustomHtml] = useState<string>();
  const [readyRefresh, setReadyRefresh] = useState<{ paper: SamplePaper; html?: string } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionFeedback, setActionFeedback] = useState('');
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState({ answered: 0, percent: 0 });
  const answeredRef = useRef(0);
  answeredRef.current = progress.answered;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const reduced = useReducedMotion();
  const paper = customPaper ?? (Object.hasOwn(SAMPLE_PAPERS, paperId) ? SAMPLE_PAPERS[paperId] : undefined) ?? fetched;
  const path = `/p/${encodeURIComponent(paperId)}`;
  const total = paper?.questions.length ?? 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (Object.hasOwn(SAMPLE_PAPERS, paperId)) return;
    const controller = new AbortController();
    fetch(`/api/papers/${encodeURIComponent(paperId)}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.success || !data.paper) throw new Error('无法加载试卷');
        if (!controller.signal.aborted) {
          setFetched(data.paper);
          if (data.hasCustomHtml && typeof data.html === 'string') {
            setFetchedCustomHtml(data.html);
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && !customPaper) setLoadError('无法加载试卷，请稍后重试');
      });
    return () => controller.abort();
  }, [paperId, customPaper]);

  useEffect(() => {
    if (!paper?.enriching || Object.hasOwn(SAMPLE_PAPERS, paperId)) return;
    let active = true;
    const deadline = Date.now() + 120_000;
    const timer = window.setInterval(async () => {
      if (!active || Date.now() >= deadline) {
        window.clearInterval(timer);
        return;
      }
      try {
        const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}`, { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (!active || !res.ok || !data?.paper || data.paper.enriching) return;
        const nextHtml = data.hasCustomHtml && typeof data.html === 'string' ? data.html : undefined;
        if (answeredRef.current === 0) {
          setFetched(data.paper);
          if (nextHtml) setFetchedCustomHtml(nextHtml);
        } else {
          setReadyRefresh({ paper: data.paper, html: nextHtml });
        }
        window.clearInterval(timer);
      } catch {}
    }, 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [paper?.enriching, paperId]);

  const iframeSrcDoc = useMemo(() => {
    if (fetchedCustomHtml) return fetchedCustomHtml;
    if (!paper) return undefined;
    return generateStandaloneTestHtml(paper, { useViewerBridge: true });
  }, [paper, fetchedCustomHtml]);

  const storageKey = 'tpaper:answers:v1:' + paperId;

  useEffect(() => {
    const controller = new AbortController();
    const syncController = createWebPaperSyncController(paperId, storageKey, (hydratedJson) => {
      try {
        iframeRef.current?.contentWindow?.postMessage({
          type: 'TPAPER_RESTORE_STATE',
          value: hydratedJson,
        }, '*');
      } catch {}
    });

    const restoreLocal = () => {
      try {
        iframeRef.current?.contentWindow?.postMessage({
          type: 'TPAPER_RESTORE_STATE',
          value: localStorage.getItem(storageKey),
        }, '*');
      } catch {}
    };

    async function handleMessage(event: MessageEvent) {
      const frame = iframeRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== 'null') return;
      const data = event.data;
      if (data?.type === 'TPAPER_READY') {
        restoreLocal();
        void syncController.hydrate();
      } else if (data?.type === 'TPAPER_SAVE_STATE' && typeof data.value === 'string') {
        syncController.saveLocalAndScheduleSync(data.value);
      } else if (data?.type === 'TPAPER_PROGRESS' && typeof data.answered === 'number' && Number.isFinite(data.answered)) {
        const answered = Math.min(total, Math.max(0, Math.floor(data.answered)));
        setProgress({ answered, percent: total ? Math.round(answered / total * 100) : 0 });
      } else if (data?.type === 'TPAPER_GRADE_REQUEST' && typeof data.id === 'number') {
        await handleGradeBridgeRequest(frame, data, controller.signal);
      } else if (data?.type === 'TPAPER_API_REQUEST' && typeof data.id === 'number') {
        await handleApiBridgeRequest(frame, data, controller.signal);
      } else if (data?.type === 'TPAPER_NAVIGATE_PAPER' && isSafePaperRouteId(data.paperId)) {
        window.location.assign(`/p/${encodeURIComponent(data.paperId)}`);
      } else if (data?.type === 'TPAPER_NAVIGATE_HOME') {
        onClose();
      } else if (data?.type === 'TPAPER_SUBMIT' && !reduced) {
        void import('canvas-confetti').then(({ default: confetti }) => {
          if (dialogRef.current?.open) {
            const canvas = dialogRef.current.querySelector('canvas');
            if (!canvas) return;
            const celebrate = confetti.create(canvas, { resize: true, useWorker: false, disableForReducedMotion: true });
            void celebrate({ particleCount: 120, spread: 80, origin: { y: 0.6 }, colors: brandColors });
          }
        }).catch(() => {});
      }
    }
    const handlePageHide = () => syncController.flush();
    window.addEventListener('message', handleMessage);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      controller.abort();
      syncController.destroy();
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [paperId, reduced, storageKey, total]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => {
      setCopied(false);
      setActionFeedback('');
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function downloadHtml() {
    if (!paper) return;
    setActionFeedback('');
    const html = fetchedCustomHtml ?? generateStandaloneTestHtml(paper, {
      gradingEndpoint: new URL('/api/papers/grade', window.location.origin).href,
    });
    downloadHtmlArtifact(html, `${paperId}-tpaper-artifact.html`);
  }

  async function copyShareUrl() {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      setCopied(true);
      setActionFeedback('已复制分享链接');
    } catch {
      setActionFeedback('无法自动复制，请打开独立页后复制地址');
    }
  }

  return (
    <dialog ref={dialogRef} aria-labelledby="test-modal-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0 text-slate-900 backdrop:bg-slate-900/60 sm:h-[92dvh] sm:max-w-[min(72rem,calc(100%_-_2rem))]">
      <motion.div initial={reduced ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }} transition={{ duration: reduced ? 0 : 0.2 }}
        className="relative flex h-full flex-col overflow-hidden bg-white sm:rounded-2xl sm:border sm:border-slate-200">
        <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 sm:px-5">
          <picture className="shrink-0">
            <source srcSet="/brand/tp-logo.webp" type="image/webp" />
            <img src="/brand/tp-logo.png" alt="TPaper" width={26} height={26} loading="lazy" decoding="async" />
          </picture>
          <div className="min-w-0 flex-1">
            <h2 id="test-modal-title" title={paper?.title} className="truncate text-sm font-semibold">{paper?.title ?? '试卷'}</h2>
            {paper ? <span className="block text-xs text-slate-600">已答 {progress.answered} / {total} 题</span> : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            {readyRefresh ? (
              <button
                type="button"
                onClick={() => {
                  setFetched(readyRefresh.paper);
                  if (readyRefresh.html) setFetchedCustomHtml(readyRefresh.html);
                  setReadyRefresh(null);
                }}
                className="rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
              >
                深度解析已就绪 · 刷新
              </button>
            ) : null}
            <button type="button" title="导出单文件 HTML" aria-label="导出单文件 HTML"
              disabled={!paper} onClick={downloadHtml} className={actionClass}>
              <Download className="size-4" aria-hidden="true" />
              <span className="hidden lg:inline">导出 HTML</span>
            </button>
            <button type="button" title={copied ? '已复制分享链接' : '复制分享链接'} aria-label="复制分享链接"
              onClick={() => void copyShareUrl()} className={actionClass}>
              {copied ? <Check className="size-4 text-emerald-700" aria-hidden="true" /> : <Link2 className="size-4" aria-hidden="true" />}
              <span className="hidden lg:inline">{copied ? '已复制' : '复制链接'}</span>
            </button>
            <a href={path} target="_blank" rel="noopener noreferrer" title="新窗口打开独立页"
              aria-label="新窗口打开独立页" className={actionClass}>
              <ExternalLink className="size-4" aria-hidden="true" />
            </a>
            <button type="button" title="关闭试卷" aria-label="关闭试卷" onClick={onClose} className={actionClass}>
              <X className="size-5" aria-hidden="true" />
            </button>
          </div>
          <div role="status" className={actionFeedback && !copied ? 'basis-full text-xs text-red-700' : 'sr-only'}>{actionFeedback}</div>
        </header>
        <div role="progressbar" aria-label="作答进度" aria-valuenow={progress.percent} className="h-[2.5px] shrink-0 overflow-hidden bg-blue-50">
          <motion.div className="h-full origin-left bg-blue-300" initial={false} animate={{ scaleX: progress.percent / 100 }}
            transition={{ duration: reduced ? 0 : 0.25 }} />
        </div>
        {iframeSrcDoc && paper ? (
          <iframe ref={iframeRef} title={paper.title} srcDoc={iframeSrcDoc} sandbox="allow-scripts"
            className="min-h-0 w-full flex-1 border-0 bg-white" />
        ) : (
          <p role={loadError ? 'alert' : 'status'} className="m-auto p-4 text-sm text-slate-600">{loadError || '正在加载试卷'}</p>
        )}
        <canvas aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 size-full" />
      </motion.div>
    </dialog>
  );
}
