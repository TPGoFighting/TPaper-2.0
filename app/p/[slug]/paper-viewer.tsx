'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { MockDifficulty, MockScale, SamplePaper } from '@/lib/sample-papers';
import { generateStandaloneTestHtml } from '@/lib/html-generator';
import { createWebPaperSyncController } from '@/lib/web-progress-bridge';
import { downloadHtmlArtifact, handleApiBridgeRequest, handleGradeBridgeRequest, isSafePaperRouteId, pollPaperJob } from '@/components/paper-bridge';
import { ParsingStageLoader } from '@/components/ParsingStageLoader';
import { ArrowLeft, Copy, Download, Sparkles, X } from 'lucide-react';

interface PaperViewerProps {
  paper: SamplePaper;
  customHtml?: string;
}

const actionClass = 'inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E2E8F0] px-2 text-xs font-semibold hover:bg-[#EFF6FF] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563EB] sm:gap-1.5 sm:px-2.5';

function isWrongOnlyRequested(): boolean {
  try {
    return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('wrongOnly') === '1';
  } catch {
    return false;
  }
}

function restoreFrameState(frame: HTMLIFrameElement | null, storageKey: string, wrongOnly = false) {
  try {
    frame?.contentWindow?.postMessage({
      type: 'TPAPER_RESTORE_STATE',
      value: localStorage.getItem(storageKey),
      ...(wrongOnly ? { wrongOnly: true } : {}),
    }, '*');
  } catch {}
}

export function PaperViewer({ paper: initialPaper, customHtml: initialCustomHtml }: PaperViewerProps) {
  const router = useRouter();
  const [paper, setPaper] = useState(initialPaper);
  const [customHtml, setCustomHtml] = useState(initialCustomHtml);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [mockOpen, setMockOpen] = useState(false);
  const [difficulty, setDifficulty] = useState<MockDifficulty>('standard');
  const [scale, setScale] = useState<MockScale>('match');
  const [customQuestionCount, setCustomQuestionCount] = useState('');
  const [customSpec, setCustomSpec] = useState('');
  const [focusNote, setFocusNote] = useState('');
  const [mockStatus, setMockStatus] = useState<'idle' | 'running' | 'ready' | 'error'>('idle');
  const [mockProgress, setMockProgress] = useState(0);
  const [mockActivity, setMockActivity] = useState('');
  const [mockError, setMockError] = useState('');
  const [generatedPaperId, setGeneratedPaperId] = useState('');
  const mockAbort = useRef<AbortController | null>(null);
  const storageKey = 'tpaper:answers:v1:' + paper.id;
  const htmlContent = useMemo(
    () => customHtml ?? generateStandaloneTestHtml(paper, { useViewerBridge: true }),
    [paper, customHtml]
  );

  useEffect(() => {
    const controller = new AbortController();
    const wrongOnly = isWrongOnlyRequested();
    const syncController = createWebPaperSyncController(paper.id, storageKey, (hydratedJson) => {
      try {
        frameRef.current?.contentWindow?.postMessage({
          type: 'TPAPER_RESTORE_STATE',
          value: hydratedJson,
          ...(wrongOnly ? { wrongOnly: true } : {}),
        }, '*');
      } catch {}
    });

    const handleMessage = async (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== 'null') return;
      const message = event.data;
      if (message?.type === 'TPAPER_READY') {
        restoreFrameState(frameRef.current, storageKey, wrongOnly);
        void syncController.hydrate();
      } else if (message?.type === 'TPAPER_SAVE_STATE' && typeof message.value === 'string') {
        syncController.saveLocalAndScheduleSync(message.value);
      } else if (message?.type === 'TPAPER_GRADE_REQUEST' && typeof message.id === 'number') {
        await handleGradeBridgeRequest(frame, message, controller.signal);
      } else if (message?.type === 'TPAPER_API_REQUEST' && typeof message.id === 'number') {
        await handleApiBridgeRequest(frame, message, controller.signal);
      } else if (message?.type === 'TPAPER_NAVIGATE_PAPER' && isSafePaperRouteId(message.paperId)) {
        router.push(`/p/${encodeURIComponent(message.paperId)}`);
      } else if (message?.type === 'TPAPER_NAVIGATE_HOME') {
        router.push('/');
      }
    };

    const handlePageHide = () => syncController.flush();
    window.addEventListener('message', handleMessage);
    window.addEventListener('pagehide', handlePageHide);
    restoreFrameState(frameRef.current, storageKey, wrongOnly);
    void syncController.hydrate();
    return () => {
      controller.abort();
      syncController.destroy();
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [paper.id, storageKey]);

  useEffect(() => {
    setPaper(initialPaper);
    setCustomHtml(initialCustomHtml);
  }, [initialPaper, initialCustomHtml]);

  useEffect(() => {
    if (!paper.enriching) return;
    let active = true;
    const deadline = Date.now() + 120_000;
    const timer = window.setInterval(async () => {
      if (!active || Date.now() >= deadline) {
        window.clearInterval(timer);
        return;
      }
      try {
        const res = await fetch(`/api/papers/${encodeURIComponent(paper.id)}`, { cache: 'no-store' });
        const data = await res.json().catch(() => null);
        if (!active || !res.ok || !data?.paper || data.paper.enriching) return;
        setPaper(data.paper);
        if (data.hasCustomHtml && typeof data.html === 'string') setCustomHtml(data.html);
        window.clearInterval(timer);
      } catch {}
    }, 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [paper.enriching, paper.id]);

  useEffect(() => () => mockAbort.current?.abort(), []);

  async function handleStartMock() {
    if (mockStatus === 'running') return;
    const trimmedCount = customQuestionCount.trim();
    let parsedCount: number | undefined;
    if (scale === 'custom' && trimmedCount) {
      if (!/^\d+$/.test(trimmedCount)) {
        setMockError('自定义题量请输入 1 到 50 之间的整数');
        setMockStatus('error');
        return;
      }
      parsedCount = Number(trimmedCount);
      if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 50) {
        setMockError('自定义题量请输入 1 到 50 之间的整数');
        setMockStatus('error');
        return;
      }
    }
    mockAbort.current?.abort();
    const controller = new AbortController();
    mockAbort.current = controller;
    setMockStatus('running');
    setMockProgress(8);
    setMockActivity('正在提交模拟卷生成任务…');
    setMockError('');
    setGeneratedPaperId('');

    try {
      const res = await fetch('/api/papers/mock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePaperId: paper.id,
          difficulty,
          scale,
          ...(scale === 'custom' && parsedCount !== undefined ? { customQuestionCount: parsedCount } : {}),
          ...(scale === 'custom' && customSpec.trim() ? { customSpec: customSpec.trim() } : {}),
          ...(focusNote.trim() ? { focusNote: focusNote.trim() } : {}),
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.jobId) {
        throw new Error(data.error || '启动模拟卷生成失败');
      }

      await pollPaperJob({
        jobId: data.jobId,
        signal: controller.signal,
        timeoutMessage: '模拟卷生成超时，请稍后在首页查看',
        onUpdate: (job) => {
          if (typeof job.progressPercent === 'number') setMockProgress(Math.min(99, job.progressPercent));
          if (job.liveActivity) setMockActivity(job.liveActivity);
          if (job.status === 'failed') throw new Error(job.error || '模拟卷生成失败');
          if (job.status === 'ready' && job.paperId) {
            setMockProgress(100);
            setMockActivity('模拟卷已就绪');
            setGeneratedPaperId(job.paperId);
            setMockStatus('ready');
            return true;
          }
        },
      });
    } catch (err: any) {
      if (controller.signal.aborted) return;
      setMockError(err?.message || '模拟卷生成失败');
      setMockStatus('error');
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopyStatus('链接已复制');
    } catch {
      setCopyStatus('无法复制链接');
    }
  }

  function handleDownload() {
    downloadHtmlArtifact(customHtml ?? generateStandaloneTestHtml(paper), `${paper.id}-tpaper.html`);
  }

  return (
    <div className="tpaper-viewer flex h-[100dvh] min-w-0 flex-col overflow-hidden bg-white text-[#0F172A]">
      <style>{`
        html:has(.tpaper-viewer), body:has(.tpaper-viewer) {
          min-height: 0;
          overflow: hidden;
          overscroll-behavior: none;
        }
      `}</style>
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#E2E8F0] px-3 sm:gap-3 sm:px-5">
        <Link href="/" className="inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg text-xs font-semibold hover:text-[#2563EB]" aria-label="返回首页">
          <picture>
            <source srcSet="/brand/tp-logo.webp" type="image/webp" />
            <img src="/brand/tp-logo.png" alt="TP" width={32} height={32} decoding="async" />
          </picture>
          <ArrowLeft size={14} className="hidden sm:block" aria-hidden="true" />
          <span className="hidden sm:inline">返回首页</span>
        </Link>
        <h1 className="hidden min-w-0 flex-1 truncate text-sm font-semibold sm:inline" title={paper.title}>{paper.title}</h1>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            className="inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-2 text-xs font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] sm:gap-1.5 sm:px-2.5"
            onClick={() => {
              if (mockStatus === 'error' || mockStatus === 'ready') setMockStatus('idle');
              setMockOpen(true);
            }}
          >
            <Sparkles size={15} aria-hidden="true" />
            生成模拟卷
          </button>
          <button type="button" className={actionClass} onClick={handleCopy} aria-label={copyStatus || '复制链接'}>
            <Copy size={15} aria-hidden="true" />
            <span className="hidden sm:inline">{copyStatus || '复制链接'}</span>
          </button>
          <span className="sr-only" role="status">{copyStatus}</span>
          <button type="button" className={actionClass} onClick={handleDownload} aria-label="导出 HTML">
            <Download size={15} aria-hidden="true" />
            <span className="hidden sm:inline">导出 HTML</span>
          </button>
          <Link href="/download" className={`${actionClass} text-slate-600`}>
            下载 App
          </Link>
        </div>
      </header>
      {mockOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="生成同款模拟卷" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">生成同款模拟卷</h2>
              <button type="button" aria-label="关闭" onClick={() => setMockOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
                <X size={18} />
              </button>
            </div>
            <p className="mb-4 truncate text-xs text-slate-500" title={paper.title}>参考试卷：{paper.title}</p>
            <div className="space-y-3">
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">难度</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    { id: 'easy', label: '基础' },
                    { id: 'standard', label: '标准' },
                    { id: 'hard', label: '拔高' },
                  ] as const).map((item) => (
                    <button key={item.id} type="button" disabled={mockStatus === 'running'}
                      onClick={() => setDifficulty(item.id)}
                      className={`rounded-lg border py-1.5 text-xs font-semibold ${
                        difficulty === item.id ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">命题标准</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    { id: 'match', label: '与原卷一致' },
                    { id: 'custom', label: '自定义' },
                  ] as const).map((item) => (
                    <button key={item.id} type="button" disabled={mockStatus === 'running'}
                      onClick={() => setScale(item.id)}
                      className={`rounded-lg border py-1.5 text-xs font-semibold ${
                        scale === item.id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {scale === 'custom' ? (
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1}
                    max={50}
                    inputMode="numeric"
                    disabled={mockStatus === 'running'}
                    value={customQuestionCount}
                    onChange={(event) => setCustomQuestionCount(event.target.value)}
                    placeholder="题数（选填）"
                    className="w-28 rounded-lg border border-slate-200 px-3 py-2 text-xs outline-blue-500 placeholder:text-slate-400"
                  />
                  <input
                    type="text"
                    disabled={mockStatus === 'running'}
                    value={customSpec}
                    onChange={(event) => setCustomSpec(event.target.value)}
                    maxLength={300}
                    placeholder="自定义标准（如：单选8题、大题2题）"
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs outline-blue-500 placeholder:text-slate-400"
                  />
                </div>
              ) : null}
              <input
                type="text"
                disabled={mockStatus === 'running'}
                value={focusNote}
                onChange={(event) => setFocusNote(event.target.value)}
                maxLength={300}
                placeholder="补充要求（可选，如：增加计算题难度）"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs outline-blue-500 placeholder:text-slate-400"
              />
              {mockStatus === 'running' ? (
                <ParsingStageLoader
                  compact
                  title={paper.title}
                  activity={mockActivity || '正在生成模拟卷…'}
                  progress={mockProgress}
                  status="running"
                  mascotState="notes"
                />
              ) : null}
              {mockStatus === 'error' ? (
                <p role="alert" className="text-xs text-red-600">{mockError}</p>
              ) : null}
              <div className="flex items-center justify-end gap-2 pt-1">
                {mockStatus === 'ready' && generatedPaperId ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMockOpen(false);
                      router.push(`/p/${encodeURIComponent(generatedPaperId)}`);
                    }}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    进入模拟卷作答
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={mockStatus === 'running'}
                    onClick={() => void handleStartMock()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    <Sparkles size={15} aria-hidden="true" />
                    {mockStatus === 'running' ? '正在生成中…' : '开始生成'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <iframe
        ref={frameRef}
        srcDoc={htmlContent}
        title={paper.title}
        sandbox="allow-scripts"
        onLoad={() => restoreFrameState(frameRef.current, storageKey)}
        className="block h-[calc(100dvh-44px)] w-full min-w-0 shrink-0 border-0"
      />
    </div>
  );
}
