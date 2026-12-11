'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, BookOpen, Camera, ClipboardPaste, FileText, Images, Layers, Library, Plus, Search, Sparkles, UploadCloud, X } from 'lucide-react';
import type { JobStatus, UploadMode } from '@/lib/agent/types';
import type { MockDifficulty, MockScale, SamplePaper } from '@/lib/sample-papers';
import { ParsingStageLoader } from './ParsingStageLoader';
import { RubricFusionModal } from './RubricFusionModal';
import { pollPaperJob } from './paper-bridge';

const transcribeStages = ['文档摄入', '考点与解析', '交互构建', '质量审计', '发布就绪'];
const mockStages = ['读取资料', '命题蓝图', '生成模拟题', '质量审计', '模拟卷就绪'];
const mascots = ['think', 'notes', 'notes', 'focus', 'like'] as const;
const stageIndex: Record<Exclude<JobStatus, 'failed'>, number> = {
  uploaded: 0, parsing: 0, understanding: 1, designing: 2, generating: 2, verifying: 3, repairing: 3, ready: 4,
};
const samples = [
  { label: '微积分', id: 'calculus-midterm' },
  { label: '大学物理', id: 'njupt-physics-exam' },
  { label: '操作系统', id: 'os-exam-b' },
  { label: '高考物理', id: 'physics-mechanics' },
];
const inputModes = [
  { id: 'file', label: '上传文件', icon: FileText },
  { id: 'text', label: '粘贴文本', icon: ClipboardPaste },
] as const;

type MockSourceKind = 'mock-material' | 'mock-paper' | 'existing-paper';
type PaperOption = { id: string; title: string; subject: string; questionCount: number; isSample?: boolean };
type UploadTarget = { uploadBaseUrl: string; authToken?: string };

const pollInterval = 2500;
const maxPollAttempts = 720; // up to 30 minutes for large multi-page scanned PDFs
const activeJobStorageKey = 'tpaper:active-job:v1';
const timeoutMessage = '生成任务处理超时，请稍后重试';
const MAX_UPLOAD_FILES = 30;
const DIRECT_UPLOAD_MAX_BYTES = 256 * 1024;
const CHUNK_SIZE_BYTES = 128 * 1024;
const UPLOAD_CONNECT_TIMEOUT_MS = 10_000;

function uploadRequestOptions(authToken?: string, contentType?: string): RequestInit {
  return {
    headers: {
      ...(contentType ? { 'Content-Type': contentType } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    ...(authToken ? { credentials: 'omit' } : {}),
  };
}

async function getUploadTarget(mode: UploadMode, signal: AbortSignal): Promise<UploadTarget> {
  const res = await fetch('/api/papers/upload/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_CONNECT_TIMEOUT_MS)]),
  }).catch(() => undefined);
  const payload = await res?.json().catch(() => undefined);
  signal.throwIfAborted();

  if (res && payload && [401, 402, 403, 503].includes(res.status)) {
    const err = new Error(payload.error || '启动转换失败，请重试') as Error & { needsUpgrade?: boolean };
    if (res.status === 402 || payload.code === 'PAYMENT_REQUIRED') err.needsUpgrade = true;
    throw err;
  }

  return res?.ok && payload?.success && typeof payload.uploadBaseUrl === 'string'
    && payload.uploadBaseUrl && typeof payload.token === 'string' && payload.token
    ? { uploadBaseUrl: payload.uploadBaseUrl, authToken: payload.token }
    : { uploadBaseUrl: '' };
}

function makeUploadId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `up-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseOptionalQuestionCount(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : undefined;
}

type ConversionInput =
  | { files: File[] }
  | { text: string }
  | { sample: typeof samples[number] }
  | { existingPaper: PaperOption };

interface InteractiveDropzoneProps {
  onPaperReady: (paperId: string, customPaper?: SamplePaper) => void;
}

export function InteractiveDropzone({ onPaperReady }: InteractiveDropzoneProps) {
  const [workMode, setWorkMode] = useState<'transcribe' | 'mock'>('transcribe');
  const [mockSource, setMockSource] = useState<MockSourceKind>('mock-material');
  const [difficulty, setDifficulty] = useState<MockDifficulty>('standard');
  const [scale, setScale] = useState<MockScale>('material');
  const [customQuestionCount, setCustomQuestionCount] = useState('');
  const [customSpec, setCustomSpec] = useState('');
  const [focusNote, setFocusNote] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [libraryPapers, setLibraryPapers] = useState<PaperOption[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [selectedExistingId, setSelectedExistingId] = useState('');
  const [runningMock, setRunningMock] = useState(false);
  const [rubricOpen, setRubricOpen] = useState(false);

  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [draft, setDraft] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [view, setView] = useState<'idle' | 'running' | 'ready' | 'error'>('idle');
  const [stage, setStage] = useState(0);
  const [progress, setProgress] = useState(0);
  const [fileName, setFileName] = useState('');
  const [liveActivity, setLiveActivity] = useState('');
  const [error, setError] = useState('');
  const [needsUpgrade, setNeedsUpgrade] = useState(false);
  const [sampleId, setSampleId] = useState<string>();
  const [result, setResult] = useState<{ id: string; paper?: SamplePaper }>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (workMode !== 'mock' || mockSource !== 'existing-paper' || libraryPapers.length > 0 || libraryLoading) return;
    setLibraryLoading(true);
    fetch('/api/papers', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (data?.success && Array.isArray(data.papers)) {
          setLibraryPapers(data.papers);
          if (!selectedExistingId && data.papers[0]?.id) setSelectedExistingId(data.papers[0].id);
        }
      })
      .catch(() => {})
      .finally(() => setLibraryLoading(false));
  }, [workMode, mockSource, libraryPapers.length, libraryLoading, selectedExistingId]);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(activeJobStorageKey);
      if (raw) {
        const saved = JSON.parse(raw) as { jobId?: string; fileName?: string; sampleId?: string; isMock?: boolean };
        if (saved?.jobId) {
          const controller = new AbortController();
          request.current = controller;
          setFileName(saved.fileName || '恢复中的试卷任务');
          setSampleId(saved.sampleId);
          setRunningMock(Boolean(saved.isMock));
          setView('running');
          void pollJobStatus(saved.jobId, controller.signal, saved.sampleId)
            .catch((failure) => {
              if (!controller.signal.aborted) {
                try { sessionStorage.removeItem(activeJobStorageKey); } catch {}
                setError(failure instanceof Error ? failure.message : '转换任务中断，请重试');
                setView('error');
              }
            })
            .finally(() => {
              request.current = null;
            });
        }
      }
    } catch {}
    return () => request.current?.abort();
  }, []);

  function pollJobStatus(jobId: string, signal: AbortSignal, fallbackId?: string) {
    return pollPaperJob({
      jobId,
      signal,
      intervalMs: pollInterval,
      maxAttempts: maxPollAttempts,
      timeoutMessage,
      onUpdate: (job) => {
        if (job.mode === 'mock-material' || job.mode === 'mock-paper') setRunningMock(true);
        if (job.liveActivity) setLiveActivity(job.liveActivity);
        if (job.status === 'failed') {
          try { sessionStorage.removeItem(activeJobStorageKey); } catch {}
          throw new Error(job.error || '生成流水线处理失败');
        }
        if (job.status === 'ready') {
          try { sessionStorage.removeItem(activeJobStorageKey); } catch {}
          const id = job.paperId || job.paper?.id || fallbackId;
          if (!id) throw new Error('生成任务未返回试卷');
          setResult({ id, paper: job.paper });
          setStage(4);
          setProgress(100);
          setView('ready');
          return true;
        }
        setStage(stageIndex[job.status] ?? 0);
        if (typeof job.progressPercent === 'number' && Number.isFinite(job.progressPercent)) {
          const reportedProgress = Math.min(99, job.progressPercent);
          setProgress((previous) => Math.max(previous, reportedProgress));
        }
      },
    });
  }

  function startExternalMockJob(job: { jobId: string; fileName: string }) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSampleId(undefined);
    setFileName(job.fileName);
    setRunningMock(true);
    setLiveActivity('');
    setStage(0);
    setProgress(0);
    setResult(undefined);
    setError('');
    setNeedsUpgrade(false);
    setView('running');
    try {
      sessionStorage.setItem(activeJobStorageKey, JSON.stringify({ jobId: job.jobId, fileName: job.fileName, isMock: true }));
    } catch {}
    void pollJobStatus(job.jobId, controller.signal)
      .catch((failure) => {
        if (!controller.signal.aborted) {
          try { sessionStorage.removeItem(activeJobStorageKey); } catch {}
          setError(failure instanceof Error ? failure.message : '转换任务中断，请重试');
          setView('error');
        }
      })
      .finally(() => {
        request.current = null;
      });
  }

  async function uploadChunkedFiles(
    files: File[],
    compositeName: string,
    effectiveMode: UploadMode,
    mockConfig: Record<string, unknown> | undefined,
    signal: AbortSignal,
    { uploadBaseUrl, authToken }: UploadTarget,
  ): Promise<Response> {
    const descriptors: Array<{ uploadId: string; totalChunks: number; fileName: string; mimeType?: string }> = [];
    const workerController = new AbortController();
    const chunkSignal = AbortSignal.any([signal, workerController.signal]);
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    let activeBaseUrl = uploadBaseUrl;
    let uploadedBytes = 0;
    setLiveActivity('正在上传 0%');
    for (const file of files) {
      chunkSignal.throwIfAborted();
      const uploadId = makeUploadId();
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));
      const uploadChunk = async (index: number) => {
        const body = file.slice(index * CHUNK_SIZE_BYTES, (index + 1) * CHUNK_SIZE_BYTES);
        const query = new URLSearchParams({
          uploadId,
          chunkIndex: String(index),
          totalChunks: String(totalChunks),
          ...(effectiveMode !== 'transcribe' ? { mode: effectiveMode } : {}),
        });
        for (let attempt = 0; ; attempt++) {
          chunkSignal.throwIfAborted();
          let res: Response | undefined;
          let payload;
          let transportError: unknown;
          try {
            res = await fetch(`${activeBaseUrl}/api/papers/upload/chunk?${query}`, {
              method: 'POST',
              ...uploadRequestOptions(activeBaseUrl ? authToken : undefined, 'application/octet-stream'),
              body,
              signal: AbortSignal.any([
                chunkSignal,
                AbortSignal.timeout(activeBaseUrl && index === 0 ? UPLOAD_CONNECT_TIMEOUT_MS : 45_000),
              ]),
            });
            payload = await res.json().catch((error) => {
              if (!(error instanceof SyntaxError)) throw error;
            });
          } catch (error) {
            transportError = error;
          }
          chunkSignal.throwIfAborted();
          if (res?.ok && payload?.success) {
            uploadedBytes += body.size;
            const percent = Math.floor(uploadedBytes / totalBytes * 100);
            setLiveActivity(`正在上传 ${percent}%`);
            setProgress(Math.min(18, Math.round(percent * 0.18)));
            return true;
          }

          const retryable = !res || res.status >= 500 || (res.ok && transportError)
            || (payload === undefined && [400, 408, 429].includes(res.status));
          if (retryable && index === 0 && activeBaseUrl) return false;
          if (!retryable || attempt === 3) {
            if (transportError && (!res || res.ok)) throw transportError;
            const err = new Error(payload?.error || `上传 ${file.name} 分片失败`) as Error & { needsUpgrade?: boolean };
            if (res?.status === 402 || payload?.code === 'PAYMENT_REQUIRED') err.needsUpgrade = true;
            throw err;
          }

          await new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              chunkSignal.removeEventListener('abort', finish);
              resolve();
            };
            const timer = setTimeout(finish, 300 * 2 ** attempt);
            chunkSignal.addEventListener('abort', finish, { once: true });
          });
        }
      };
      if (!await uploadChunk(0)) {
        activeBaseUrl = '';
        // Keep all files and the completion request on the same origin.
        if (descriptors.length) {
          return uploadChunkedFiles(files, compositeName, effectiveMode, mockConfig, signal, { uploadBaseUrl: '' });
        }
        await uploadChunk(0);
      }
      let nextChunk = 1;
      const worker = async () => {
        while (nextChunk < totalChunks) await uploadChunk(nextChunk++);
      };
      try {
        await Promise.all(Array.from({ length: Math.min(6, totalChunks - 1) }, worker));
      } catch (error) {
        workerController.abort();
        throw error;
      }
      descriptors.push({
        uploadId,
        totalChunks,
        fileName: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
      });
    }

    const completeBody = descriptors.length === 1
      ? {
          ...descriptors[0],
          ...(effectiveMode !== 'transcribe' ? { mode: effectiveMode, mockConfig } : {}),
        }
      : {
          files: descriptors,
          fileName: compositeName,
          ...(effectiveMode !== 'transcribe' ? { mode: effectiveMode, mockConfig } : {}),
        };
    return fetch(`${activeBaseUrl}/api/papers/upload/complete`, {
      method: 'POST',
      ...uploadRequestOptions(activeBaseUrl ? authToken : undefined, 'application/json'),
      body: JSON.stringify(completeBody),
      signal,
    });
  }

  async function startConversion(input: ConversionInput) {
    if (request.current) return;

    const sample = 'sample' in input ? input.sample : undefined;
    const existing = 'existingPaper' in input ? input.existingPaper : undefined;
    const files = 'files' in input ? input.files : undefined;
    const isMock = !sample && (workMode === 'mock' || Boolean(existing));
    const effectiveMode: UploadMode = existing ? 'mock-paper'
      : workMode === 'mock' ? (mockSource === 'existing-paper' ? 'mock-paper' : mockSource)
      : 'transcribe';
    const effectiveScale: MockScale = effectiveMode === 'mock-material' && scale === 'match'
      ? 'material'
      : existing && scale === 'material'
        ? 'match'
        : scale;
    const trimmedCount = customQuestionCount.trim();
    const parsedCount = parseOptionalQuestionCount(trimmedCount);
    if (isMock && effectiveScale === 'custom' && trimmedCount && parsedCount === undefined) {
      setError('自定义题量请输入 1 到 50 之间的整数');
      return;
    }
    const mockConfig = isMock ? {
      difficulty,
      scale: effectiveScale,
      ...(effectiveScale === 'custom' && parsedCount !== undefined ? { customQuestionCount: parsedCount } : {}),
      ...(effectiveScale === 'custom' && customSpec.trim() ? { customSpec: customSpec.trim() } : {}),
      ...(focusNote.trim() ? { focusNote: focusNote.trim() } : {}),
    } : undefined;

    const controller = new AbortController();
    request.current = controller;
    const name = existing ? `${existing.title}（模拟卷）`
      : files?.length === 1 ? files[0].name
      : files && files.length > 1 ? `${files[0].name.replace(/\.[^.]+$/, '')} 等 ${files.length} 个文件`
      : sample?.label
      ?? (effectiveMode === 'mock-material' ? '学习资料.txt' : '试卷题目.txt');
    setSampleId(sample?.id);
    setFileName(name);
    setRunningMock(isMock);
    setLiveActivity('');
    setStage(0);
    setProgress(0);
    setResult(undefined);
    setError('');
    setNeedsUpgrade(false);
    setView('running');

    try {
      const uploadSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
      let response: Response;
      let data;
      if (sample) {
        response = await fetch('/api/papers/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: name, paperId: sample.id }),
          signal: uploadSignal,
        });
      } else if (existing) {
        response = await fetch('/api/papers/mock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourcePaperId: existing.id,
            ...mockConfig,
          }),
          signal: uploadSignal,
        });
      } else if (files?.length) {
        const target = await getUploadTarget(effectiveMode, uploadSignal);
        const { uploadBaseUrl, authToken } = target;
        const totalSize = files.reduce((sum, file) => sum + file.size, 0);
        if (totalSize > DIRECT_UPLOAD_MAX_BYTES) {
          response = await uploadChunkedFiles(files, name, effectiveMode, mockConfig, uploadSignal, target);
        } else {
          const body = new FormData();
          for (const file of files) body.append('files', file);
          body.append('fileName', name);
          if (effectiveMode !== 'transcribe') {
            body.append('mode', effectiveMode);
            body.append('mockConfig', JSON.stringify(mockConfig));
          }
          const direct = await fetch(`${uploadBaseUrl}/api/papers/upload`, {
            method: 'POST',
            ...uploadRequestOptions(authToken),
            body,
            signal: uploadBaseUrl
              ? AbortSignal.any([uploadSignal, AbortSignal.timeout(UPLOAD_CONNECT_TIMEOUT_MS)])
              : uploadSignal,
          }).catch(() => uploadSignal.throwIfAborted());
          const directData = await direct?.json().catch((error) => {
            uploadSignal.throwIfAborted();
            if (direct.ok && error instanceof SyntaxError) throw error;
          });
          if (!direct || [408, 429, 502, 503, 504].includes(direct.status)
            || (directData === undefined && (direct.ok || direct.status === 400))) {
            response = await uploadChunkedFiles(files, name, effectiveMode, mockConfig, uploadSignal, target);
          } else {
            response = direct;
            data = directData ?? null;
          }
        }
      } else {
        const body = new FormData();
        if ('text' in input) body.append('text', input.text);
        if (effectiveMode !== 'transcribe') {
          body.append('mode', effectiveMode);
          body.append('mockConfig', JSON.stringify(mockConfig));
        }
        response = await fetch('/api/papers/upload', { method: 'POST', body, signal: uploadSignal });
      }
      if (data === undefined) data = await response.json();
      if (!response.ok || !data?.success || !data.jobId) {
        const err = new Error(data?.error || '启动转换失败，请重试') as Error & { needsUpgrade?: boolean };
        if (response.status === 402 || data?.code === 'PAYMENT_REQUIRED') err.needsUpgrade = true;
        throw err;
      }
      if (files?.length) {
        setSelectedFiles([]);
        setLiveActivity('');
      }
      try {
        sessionStorage.setItem(activeJobStorageKey, JSON.stringify({ jobId: data.jobId, fileName: name, sampleId: sample?.id, isMock }));
      } catch {}
      if (!controller.signal.aborted) await pollJobStatus(data.jobId, controller.signal, sample?.id);
    } catch (failure) {
      if (!controller.signal.aborted) {
        const isUpgradeRequired = Boolean((failure as { needsUpgrade?: boolean } | null)?.needsUpgrade);
        setNeedsUpgrade(isUpgradeRequired);
        setError(failure instanceof Error && failure.name === 'TimeoutError'
          ? timeoutMessage
          : failure instanceof Error ? failure.message : '启动转换失败，请重试');
        setView('error');
      }
    } finally {
      request.current = null;
    }
  }

  function appendSelectedFiles(incoming: FileList | File[] | null | undefined) {
    if (!incoming) return;
    const list = Array.from(incoming).filter((file) => file.size > 0);
    if (!list.length) return;
    setError('');
    setSelectedFiles((prev) => {
      const seen = new Set(prev.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
      const next = [...prev];
      for (const file of list) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (seen.has(key) || next.length >= MAX_UPLOAD_FILES) continue;
        seen.add(key);
        next.push(file);
      }
      return next;
    });
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    appendSelectedFiles(event.currentTarget.files);
    event.currentTarget.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    appendSelectedFiles(event.dataTransfer.files);
  }

  const primaryButton = 'inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-40';
  const stages = runningMock ? mockStages : transcribeStages;
  const visibleScaleOptions: Array<{ id: MockScale; label: string }> = mockSource === 'mock-material'
    ? [{ id: 'material', label: '按资料规定' }, { id: 'custom', label: '自定义' }]
    : mockSource === 'mock-paper'
      ? [{ id: 'match', label: '与原卷一致' }, { id: 'material', label: '按资料规定' }, { id: 'custom', label: '自定义' }]
      : [{ id: 'match', label: '与原卷一致' }, { id: 'custom', label: '自定义' }];
  const activeScale: MockScale = visibleScaleOptions.some((item) => item.id === scale)
    ? scale
    : visibleScaleOptions[0].id;
  const filteredPapers = libraryPapers.filter((paper) => {
    const q = libraryQuery.trim().toLowerCase();
    return !q || paper.title.toLowerCase().includes(q) || paper.subject.toLowerCase().includes(q);
  });
  const selectedPaper = libraryPapers.find((paper) => paper.id === selectedExistingId);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      {view !== 'idle' ? (
        <div role="progressbar" aria-label="试卷转换进度" aria-valuenow={progress} className="h-[2.5px] overflow-hidden bg-blue-50">
          <motion.div
            className="h-full origin-left bg-blue-300"
            initial={false}
            animate={{ scaleX: progress / 100 }}
            transition={{ duration: reduceMotion ? 0 : 0.35 }}
          />
        </div>
      ) : null}
      <div className="p-4 sm:p-6">
        {view === 'idle' ? (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="工作模式">
                <button type="button" role="tab" aria-selected={workMode === 'transcribe'}
                  onClick={() => setWorkMode('transcribe')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${workMode === 'transcribe' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  <FileText className="size-3.5" aria-hidden="true" />
                  <span>原卷转录</span>
                </button>
                <button type="button" role="tab" aria-selected={workMode === 'mock'}
                  onClick={() => setWorkMode('mock')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${workMode === 'mock' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  <span>生成模拟卷</span>
                </button>
              </div>
              {!(workMode === 'mock' && mockSource === 'existing-paper') && (
                <div className="inline-flex gap-1 rounded-xl bg-slate-50 p-1" role="group" aria-label="输入方式">
                  {inputModes.map(({ id, label, icon: Icon }) => (
                    <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}
                      className="relative inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 aria-pressed:text-blue-700">
                      {mode === id ? (
                        <motion.span layoutId={reduceMotion ? undefined : 'dropzone-tab'} className="absolute inset-0 rounded-lg bg-blue-100"
                          transition={{ type: 'spring', stiffness: 320, damping: 24 }} />
                      ) : null}
                      <Icon className="relative size-3.5" aria-hidden="true" />
                      <span className="relative">{label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {workMode === 'mock' ? (
              <div className="mb-4 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="模拟卷来源">
                  {([
                    { id: 'mock-material', label: '学习资料', icon: BookOpen },
                    { id: 'mock-paper', label: '往年真题', icon: FileText },
                    { id: 'existing-paper', label: '站内试卷', icon: Library },
                  ] as const).map(({ id, label, icon: Icon }) => (
                    <button key={id} type="button" aria-pressed={mockSource === id}
                      onClick={() => {
                        setMockSource(id);
                        if (id === 'mock-material' && scale === 'match') setScale('material');
                        if (id !== 'mock-material' && scale === 'material') setScale('match');
                        if (id === 'existing-paper' && scale === 'material') setScale('match');
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                        mockSource === id
                          ? 'border-blue-300 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}>
                      <Icon className="size-3.5" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setRubricOpen(true)}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700 transition hover:border-blue-300 hover:bg-blue-50"
                  >
                    <Layers className="size-3.5" aria-hidden="true" />
                    <span>多卷融合</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                    {([
                      { id: 'easy', label: '基础' },
                      { id: 'standard', label: '标准' },
                      { id: 'hard', label: '拔高' },
                    ] as const).map((item) => (
                      <button key={item.id} type="button" onClick={() => setDifficulty(item.id)}
                        className={`rounded-md px-2 py-1 font-medium ${difficulty === item.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'}`}>
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                    {visibleScaleOptions.map((item) => (
                      <button key={item.id} type="button" onClick={() => setScale(item.id)}
                        className={`rounded-md px-2 py-1 font-medium ${activeScale === item.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}>
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={focusNote}
                    onChange={(event) => setFocusNote(event.target.value)}
                    maxLength={300}
                    placeholder="补充要求（可选，如：重点考第三章）"
                    className="min-w-[180px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-blue-500 placeholder:text-slate-400"
                  />
                </div>
                {activeScale === 'custom' ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="number"
                      min={1}
                      max={50}
                      inputMode="numeric"
                      aria-label="自定义题数"
                      value={customQuestionCount}
                      onChange={(event) => {
                        setError('');
                        setCustomQuestionCount(event.target.value);
                      }}
                      placeholder="题数（选填）"
                      className="w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-blue-500 placeholder:text-slate-400"
                    />
                    <input
                      type="text"
                      aria-label="自定义出题标准"
                      value={customSpec}
                      onChange={(event) => {
                        setError('');
                        setCustomSpec(event.target.value);
                      }}
                      maxLength={300}
                      placeholder="自定义标准（如：单选10题、填空5题、大题2题，满分100分）"
                      className="min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-blue-500 placeholder:text-slate-400"
                    />
                  </div>
                ) : null}
                {error ? (
                  <p role="alert" className="text-xs text-red-600">
                    {error}
                    {needsUpgrade ? (
                      <a href="/pricing" className="ml-2 font-semibold text-blue-600 underline">前往开通 / 补充点数</a>
                    ) : null}
                  </p>
                ) : null}
              </div>
            ) : null}

            {workMode === 'mock' && mockSource === 'existing-paper' ? (
              <div className="flex min-h-56 flex-col justify-between gap-3 rounded-[14px] border border-slate-200 bg-slate-50/40 p-4">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" aria-hidden="true" />
                  <input
                    type="text"
                    value={libraryQuery}
                    onChange={(event) => setLibraryQuery(event.target.value)}
                    placeholder="搜索站内试卷或学科"
                    className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-blue-500 placeholder:text-slate-400"
                  />
                </div>
                <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                  {libraryLoading ? (
                    <p className="py-8 text-center text-xs text-slate-500">正在加载站内试卷…</p>
                  ) : filteredPapers.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-500">暂无匹配试卷</p>
                  ) : (
                    filteredPapers.map((paper) => {
                      const active = paper.id === selectedExistingId;
                      return (
                        <button key={paper.id} type="button" onClick={() => setSelectedExistingId(paper.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                            active ? 'border-blue-400 bg-blue-50/80 text-blue-900' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                          }`}>
                          <span className="min-w-0 flex-1 truncate font-medium">{paper.title}</span>
                          <span className="shrink-0 text-slate-500 tabular-nums">{paper.subject} · {paper.questionCount}题</span>
                        </button>
                      );
                    })
                  )}
                </div>
                <button type="button" disabled={!selectedPaper}
                  onClick={() => selectedPaper && void startConversion({ existingPaper: selectedPaper })}
                  className={`self-end ${primaryButton}`}>
                  <Sparkles className="size-4" aria-hidden="true" />
                  <span>生成同款模拟卷</span>
                </button>
              </div>
            ) : mode === 'file' ? (
              <motion.div
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes('Files')) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                  setIsDragging(true);
                }}
                onDragLeave={(event) => {
                  if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                    setIsDragging(false);
                  }
                }}
                onDrop={handleDrop}
                animate={{ scale: isDragging && !reduceMotion ? 1.015 : 1 }}
                transition={{ type: 'spring', stiffness: 320, damping: 24 }}
                className={`flex min-h-56 flex-col items-center justify-center rounded-[14px] border border-dashed p-5 text-center ${isDragging ? 'bg-blue-50/70 border-blue-400' : 'border-blue-200 bg-blue-50/30'}`}
              >
                <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileChange}
                  accept=".pdf,.docx,.doc,.png,.jpg,.jpeg,.webp,.txt,.md,.html,.htm" />
                <input ref={photoInputRef} type="file" multiple hidden onChange={handleFileChange}
                  accept="image/*" />
                <input ref={cameraInputRef} type="file" capture="environment" hidden onChange={handleFileChange}
                  accept="image/*" />
                <UploadCloud className="mb-3 size-8 text-blue-600" aria-hidden="true" />
                <h2 className="text-lg font-semibold">
                  {isDragging ? '松开即可添加到待处理列表'
                    : workMode === 'mock'
                      ? (mockSource === 'mock-material' ? '拖拽学习资料或照片到这里' : '拖拽往年真题或照片到这里')
                      : '拖拽试卷文件或照片到这里'}
                </h2>
                <p className="mb-4 mt-1 text-xs text-slate-500">支持一次选择多个 PDF、Word、HTML、图片、TXT，或连续拍照</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button type="button" onClick={() => fileInputRef.current?.click()} className={primaryButton}>
                    <FileText className="size-4" aria-hidden="true" />
                    <span>选择文件（可多选）</span>
                  </button>
                  <button type="button" onClick={() => photoInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    <Images className="size-4" aria-hidden="true" />
                    <span>相册多选</span>
                  </button>
                  <button type="button" onClick={() => cameraInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    <Camera className="size-4" aria-hidden="true" />
                    <span>拍照</span>
                  </button>
                </div>
                {selectedFiles.length > 0 ? (
                  <div className="mt-4 w-full max-w-lg rounded-xl border border-slate-200 bg-white p-3 text-left">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        已选 {selectedFiles.length} 个文件
                      </span>
                      <button type="button" onClick={() => setSelectedFiles([])}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800">
                        清空
                      </button>
                    </div>
                    <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                      {selectedFiles.map((file, index) => (
                        <li key={`${file.name}:${file.size}:${file.lastModified}`}
                          className="flex items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-xs">
                          <span className="shrink-0 font-semibold text-blue-600 tabular-nums">#{index + 1}</span>
                          <span className="min-w-0 flex-1 truncate text-slate-800">{file.name}</span>
                          <span className="shrink-0 text-slate-400 tabular-nums">
                            {file.size >= 1024 * 1024
                              ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
                              : `${Math.max(1, Math.round(file.size / 1024))} KB`}
                          </span>
                          <button type="button" aria-label={`移除 ${file.name}`}
                            onClick={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== index))}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700">
                            <X className="size-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                          <Plus className="size-3.5" aria-hidden="true" />
                          <span>继续添加</span>
                        </button>
                        <button type="button" onClick={() => cameraInputRef.current?.click()}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                          <Camera className="size-3.5" aria-hidden="true" />
                          <span>继续拍照</span>
                        </button>
                      </div>
                      <button type="button" onClick={() => void startConversion({ files: selectedFiles })}
                        className={primaryButton}>
                        <Sparkles className="size-4" aria-hidden="true" />
                        <span>{workMode === 'mock' ? `生成模拟卷（${selectedFiles.length}）` : `开始转换（${selectedFiles.length}）`}</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </motion.div>
            ) : (
              <form className="grid min-h-56 gap-3" onSubmit={(event) => {
                event.preventDefault();
                if (draft.trim()) void startConversion({ text: draft.trim() });
              }}>
                <textarea aria-label={workMode === 'mock' ? '学习资料或真题文本' : '试题文本'} value={draft} onChange={(event) => setDraft(event.target.value)}
                  placeholder={workMode === 'mock'
                    ? (mockSource === 'mock-material' ? '粘贴课堂笔记、讲义要点或复习资料' : '粘贴往年真题文本')
                    : '粘贴题目、选项或参考答案'}
                  className="min-h-40 w-full resize-y rounded-[14px] border border-slate-200 bg-slate-50 p-4 text-sm outline-blue-500 placeholder:text-slate-500" />
                <button type="submit" disabled={!draft.trim()} className={`justify-self-end ${primaryButton}`}>
                  {workMode === 'mock' ? '生成模拟卷' : '转换试卷'}
                </button>
              </form>
            )}
            <div className="mt-5 border-t border-slate-100 pt-4">
              <h3 className="mb-2 text-xs font-medium text-slate-500">精选样例</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {samples.map((sample) => (
                  <button key={sample.id} type="button" onClick={() => void startConversion({ sample })}
                    className="rounded-lg border border-slate-200 px-2 py-2 text-sm text-slate-700 hover:border-blue-300 hover:bg-blue-50">
                    {sample.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            <ParsingStageLoader
              title={result?.paper?.title || fileName}
              activity={liveActivity}
              progress={progress}
              status={view === 'ready' ? 'ready' : view === 'error' ? 'error' : 'running'}
              mascotState={mascots[stage]}
            />
            <ol aria-label="Agent 转换流水线" className="divide-y divide-slate-100 border-y border-slate-100">
              {stages.map((label, index) => {
                const done = index < stage || view === 'ready';
                const current = index === stage && view !== 'ready';
                const color = done ? 'bg-emerald-600' : current
                  ? view === 'error' ? 'bg-red-600' : index === 3 ? 'bg-yellow-600' : 'bg-orange-600'
                  : 'bg-slate-300';
                return (
                  <li key={label} aria-current={current ? 'step' : undefined} className="flex items-center gap-3 py-2.5 text-sm">
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${color} ${current && view === 'running' ? 'motion-safe:animate-pulse' : ''}`} />
                    <span className={current ? 'font-semibold' : 'text-slate-600'}>{label}</span>
                    <span className="ml-auto text-xs text-slate-500">
                      {done ? '完成' : current ? view === 'error' ? '失败' : '进行中' : '等待'}
                    </span>
                  </li>
                );
              })}
            </ol>
            {view === 'error' ? (
              <p role="alert" className="mt-4 text-sm text-red-700">
                {error}
                {needsUpgrade ? (
                  <a href="/pricing" className="ml-2 font-semibold text-blue-600 underline">前往开通 / 补充点数</a>
                ) : null}
              </p>
            ) : null}
            {view !== 'running' ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {result && view === 'ready' ? (
                  <button type="button" className={primaryButton} onClick={() => onPaperReady(result.id, result.paper)}>
                    开始答题 <ArrowRight className="size-4" aria-hidden="true" />
                  </button>
                ) : null}
                {view === 'error' && needsUpgrade ? (
                  <a href="/pricing" className={primaryButton}>前往开通 / 补充点数 <ArrowRight className="size-4" aria-hidden="true" /></a>
                ) : null}
                {view === 'error' && sampleId ? (
                  <button type="button" className={primaryButton} onClick={() => onPaperReady(sampleId)}>直接试做样例</button>
                ) : null}
                <button type="button" className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium hover:border-blue-300"
                  onClick={() => { setNeedsUpgrade(false); setView('idle'); }}>{view === 'error' ? '返回重试' : '转换另一份试卷'}</button>
              </div>
            ) : null}
          </>
        )}
      </div>
      <RubricFusionModal
        open={rubricOpen}
        onClose={() => setRubricOpen(false)}
        initialPapers={libraryPapers}
        defaultDifficulty={difficulty}
        onJobStarted={startExternalMockJob}
      />
    </div>
  );
}
