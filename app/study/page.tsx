'use client';

import Link from 'next/link';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Play,
  RefreshCw,
  Sparkles,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navbar } from '../../components/Navbar';
import { pollPaperJob } from '../../components/paper-bridge';
import {
  buildTypeBreakdown,
  computePredictionDelta,
  countDueReviewPapers,
  detectWeakTypeStreaks,
  roundScore,
} from '../../lib/exam-report';
import type { CanonicalPaperProgress, ExamAiDiagnosis, ExamHistoryItem } from '../../lib/study-sync';

type StudyTab = 'all' | 'wrong' | 'starred';

interface ProgressItem {
  paperId: string;
  progress: CanonicalPaperProgress;
  summary: {
    answered: number;
    wrong: number;
    starred: number;
    lastExamAt: number | null;
  };
  updatedAt: number;
}

interface PaperCatalogItem {
  id: string;
  title: string;
  subject: string;
  grade: string;
  questionCount: number;
}

const TABS: Array<{ id: StudyTab; label: string }> = [
  { id: 'all', label: '全部记录' },
  { id: 'wrong', label: '错题本' },
  { id: 'starred', label: '我的收藏' },
];

function formatUpdatedAt(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${m}-${d} ${hh}:${mm}`;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(Number(seconds) || 0));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function formatIsoShort(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? formatUpdatedAt(ms) : '';
}

function deltaToneClass(status: 'exact' | 'over' | 'under'): string {
  if (status === 'exact') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (status === 'over') return 'border-red-200 bg-red-50 text-red-700';
  return 'border-blue-200 bg-blue-50 text-blue-700';
}

function drawRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  const lines: string[] = [];
  let current = '';
  for (const ch of chars) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines) break;
    } else {
      current = next;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === maxLines && chars.length > lines.join('').length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
  }
  return lines;
}

function downloadStudyPoster(params: {
  paperId: string;
  title: string;
  subject?: string;
  entry: ExamHistoryItem;
  wrongCount: number;
  resolvedCount: number;
}) {
  const { paperId, title, subject, entry, wrongCount, resolvedCount } = params;
  const W = 1080;
  const H = 1920;
  const pad = 80;
  const cw = W - pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.04)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 36) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = 'italic 700 44px Georgia, "Times New Roman", serif';
  ctx.fillText('TransPaper', pad, 132);

  const d = new Date(entry.date);
  const dateStr = Number.isNaN(d.getTime())
    ? ''
    : `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  ctx.fillStyle = '#64748B';
  ctx.font = '600 26px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${entry.mode === 'practice' ? 'PRACTICE' : 'MOCK EXAM'}${dateStr ? ` · ${dateStr}` : ''}`, W - pad, 128);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(pad, 172, cw, 2);

  let y = 236;
  if (subject) {
    ctx.font = '600 26px system-ui, -apple-system, "PingFang SC", sans-serif';
    const sw = ctx.measureText(subject).width + 40;
    drawRoundRect(ctx, pad, y - 34, sw, 48, 12);
    ctx.fillStyle = '#EFF6FF';
    ctx.fill();
    ctx.strokeStyle = '#BFDBFE';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#2563EB';
    ctx.fillText(subject, pad + 20, y - 1);
    y += 58;
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 46px system-ui, -apple-system, "PingFang SC", sans-serif';
  for (const line of wrapCanvasText(ctx, title, cw, 3)) {
    ctx.fillText(line, pad, y);
    y += 64;
  }

  y += 28;
  const cardH = 390;
  drawRoundRect(ctx, pad, y, cw, cardH, 28);
  ctx.fillStyle = '#F8FAFC';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.stroke();

  const scoreText = String(roundScore(entry.score));
  ctx.fillStyle = '#0F172A';
  ctx.font = '800 148px system-ui, -apple-system, "PingFang SC", sans-serif';
  ctx.fillText(scoreText, pad + 54, y + 178);
  const scoreW = ctx.measureText(scoreText).width;
  ctx.fillStyle = '#64748B';
  ctx.font = '600 42px system-ui, -apple-system, "PingFang SC", sans-serif';
  ctx.fillText(`/ ${roundScore(entry.total)} 分`, pad + 72 + scoreW, y + 172);

  const delta = computePredictionDelta(entry.predictedScore, entry.score);
  if (delta) {
    const label = `自评 ${delta.predicted} vs 实得 ${delta.actual} · ${delta.status === 'exact' ? '精准命中' : delta.label}`;
    ctx.font = '600 28px system-ui, -apple-system, "PingFang SC", sans-serif';
    const pw = ctx.measureText(label).width + 44;
    drawRoundRect(ctx, pad + 54, y + 206, pw, 52, 26);
    ctx.fillStyle = delta.status === 'exact' ? '#ECFDF5' : delta.status === 'over' ? '#FEF2F2' : '#EFF6FF';
    ctx.fill();
    ctx.strokeStyle = delta.status === 'exact' ? '#A7F3D0' : delta.status === 'over' ? '#FECACA' : '#BFDBFE';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = delta.status === 'exact' ? '#065F46' : delta.status === 'over' ? '#B91C1C' : '#1D4ED8';
    ctx.fillText(label, pad + 76, y + 241);
  }

  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(pad + 54, y + 286, cw - 108, 1.5);

  const acc = entry.total > 0 ? Math.round(Math.max(0, Math.min(1, entry.score / entry.total)) * 100) : 0;
  const colW = (cw - 108) / 3;
  const stats: Array<[string, string]> = [
    ['得分率', `${acc}%`],
    ['用时', formatDuration(entry.durationSec)],
    ['失分题', `${entry.wrongIds?.length ?? wrongCount} 题`],
  ];
  stats.forEach(([k, v], i) => {
    const mx = pad + 54 + colW * i;
    ctx.fillStyle = '#64748B';
    ctx.font = '500 24px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(k, mx, y + 324);
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 32px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(v, mx, y + 362);
  });

  if (wrongCount === 0 || resolvedCount > 0) {
    const cleared = wrongCount === 0;
    ctx.save();
    ctx.translate(W - pad - 148, y + 112);
    ctx.rotate(-0.18);
    drawRoundRect(ctx, -116, -46, 232, 92, 14);
    ctx.fillStyle = cleared ? 'rgba(236, 253, 245, 0.92)' : 'rgba(248, 250, 252, 0.92)';
    ctx.fill();
    ctx.strokeStyle = cleared ? '#059669' : '#2563EB';
    ctx.lineWidth = 4;
    ctx.stroke();
    drawRoundRect(ctx, -108, -38, 216, 76, 10);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = cleared ? '#065F46' : '#1D4ED8';
    ctx.textAlign = 'center';
    ctx.font = '800 30px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(cleared ? '错题已清零' : `已封堵 ${resolvedCount} 题`, 0, -2);
    ctx.font = '700 18px ui-monospace, monospace';
    ctx.fillText(cleared ? 'CLEARED' : 'RESOLVED', 0, 25);
    ctx.restore();
    ctx.textAlign = 'left';
  }

  y += cardH + 74;
  const breakdown = entry.typeStats ? buildTypeBreakdown(entry.typeStats).slice(0, 4) : [];
  if (breakdown.length > 0) {
    ctx.fillStyle = '#475569';
    ctx.font = '700 28px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillText('题型得分分布', pad, y);
    y += 46;
    for (const row of breakdown) {
      ctx.fillStyle = '#0F172A';
      ctx.font = '700 30px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.fillText(row.label, pad, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#475569';
      ctx.font = '600 28px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(`${row.earned}/${row.total}${row.lost > 0 ? ` (-${row.lost})` : ''} · ${Math.round(row.rate * 100)}%`, W - pad, y);
      ctx.textAlign = 'left';
      y += 20;
      drawRoundRect(ctx, pad, y, cw, 20, 10);
      ctx.fillStyle = '#E2E8F0';
      ctx.fill();
      const fillW = Math.max(row.rate > 0 ? 20 : 0, Math.round(cw * row.rate));
      if (fillW > 0) {
        drawRoundRect(ctx, pad, y, fillW, 20, 10);
        ctx.fillStyle = row.rate >= 0.8 ? '#059669' : row.rate >= 0.6 ? '#2563EB' : '#DC2626';
        ctx.fill();
      }
      y += 82;
    }
  }

  if (entry.aiDiagnosis?.summary && y < 1520) {
    y += 16;
    ctx.font = '500 28px system-ui, -apple-system, "PingFang SC", sans-serif';
    const lines = wrapCanvasText(ctx, entry.aiDiagnosis.summary, cw - 72, 3);
    const boxH = 56 + lines.length * 44;
    drawRoundRect(ctx, pad, y, cw, boxH, 20);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    drawRoundRect(ctx, pad, y, 10, boxH, 5);
    ctx.fillStyle = '#2563EB';
    ctx.fill();
    ctx.fillStyle = '#0F172A';
    lines.forEach((line, idx) => {
      ctx.fillText(line, pad + 38, y + 52 + idx * 44);
    });
  }

  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(pad, H - 140, cw, 2);
  ctx.fillStyle = '#2563EB';
  drawRoundRect(ctx, pad, H - 102, 16, 16, 4);
  ctx.fill();
  ctx.fillStyle = '#475569';
  ctx.font = '600 26px Georgia, "Times New Roman", serif';
  ctx.fillText('TransPaper', pad + 30, H - 86);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 24px system-ui, -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('交互式考情战报', W - pad, H - 86);
  ctx.textAlign = 'left';

  const fileName = `${paperId.replace(/[^a-zA-Z0-9_-]+/g, '-')}-report.png`;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, 'image/png');
}

export default function StudyPage() {
  const [tab, setTab] = useState<StudyTab>('all');
  const [items, setItems] = useState<ProgressItem[]>([]);
  const [catalog, setCatalog] = useState<Record<string, PaperCatalogItem>>({});
  const [loading, setLoading] = useState(true);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [reportPaperId, setReportPaperId] = useState<string | null>(null);
  const [reportHistoryIdx, setReportHistoryIdx] = useState(0);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState('');
  const [mockState, setMockState] = useState<{
    status: 'idle' | 'running' | 'ready' | 'error';
    progress: number;
    activity: string;
    paperId?: string;
    error?: string;
    needsUpgrade?: boolean;
  }>({ status: 'idle', progress: 0, activity: '' });
  const mockAbortRef = useRef<AbortController | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [progressRes, papersRes] = await Promise.all([
        fetch('/api/me/progress', { credentials: 'include', cache: 'no-store' }),
        fetch('/api/papers', { credentials: 'include', cache: 'no-store' }),
      ]);

      if (progressRes.status === 401) {
        setUnauthenticated(true);
        setItems([]);
        return;
      }

      setUnauthenticated(false);
      const progressData = await progressRes.json().catch(() => null);
      if (!progressRes.ok || !progressData?.success) {
        throw new Error(progressData?.error || '无法加载学习记录');
      }
      setItems(Array.isArray(progressData.items) ? progressData.items : []);
      setNowMs(Date.now());

      if (papersRes.ok) {
        const papersData = await papersRes.json().catch(() => null);
        const list = Array.isArray(papersData?.papers) ? (papersData.papers as PaperCatalogItem[]) : [];
        const map: Record<string, PaperCatalogItem> = {};
        for (const paper of list) {
          if (paper?.id) map[paper.id] = paper;
        }
        setCatalog(map);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载学习记录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    return () => mockAbortRef.current?.abort();
  }, [loadData]);

  useEffect(() => {
    if (!reportPaperId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        mockAbortRef.current?.abort();
        setReportPaperId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reportPaperId]);

  const filteredItems = useMemo(() => {
    if (tab === 'wrong') return items.filter((item) => item.summary.wrong > 0);
    if (tab === 'starred') return items.filter((item) => item.summary.starred > 0);
    return items.filter(
      (item) => item.summary.answered > 0 || item.summary.wrong > 0 || item.summary.starred > 0 || item.summary.lastExamAt,
    );
  }, [items, tab]);

  const totals = useMemo(() => {
    let wrong = 0;
    let resolved = 0;
    let starred = 0;
    for (const item of items) {
      wrong += item.summary.wrong;
      resolved += item.progress?.resolvedWrongIds?.length ?? 0;
      starred += item.summary.starred;
    }
    const due = countDueReviewPapers(
      items.map((item) => ({
        wrongCount: item.summary.wrong,
        reviewDueAt: item.progress?.reviewDueAt,
      })),
      nowMs,
    );
    return { papers: items.length, wrong, resolved, starred, due };
  }, [items, nowMs]);

  const firstWrongPaper = useMemo(() => {
    const withWrong = items.filter((item) => item.summary.wrong > 0);
    if (!withWrong.length) return null;
    const dueItem = withWrong.find(
      (item) => typeof item.progress?.reviewDueAt === 'number' && item.progress.reviewDueAt <= nowMs,
    );
    return dueItem ?? withWrong[0];
  }, [items, nowMs]);

  const weakStreaks = useMemo(() => {
    const allHistories = items.flatMap((item) => item.progress?.history ?? []);
    return detectWeakTypeStreaks(allHistories);
  }, [items]);

  const activeReportItem = useMemo(
    () => (reportPaperId ? items.find((item) => item.paperId === reportPaperId) ?? null : null),
    [items, reportPaperId],
  );

  const activeHistoryDesc = useMemo(() => {
    const list = activeReportItem?.progress?.history ?? [];
    return [...list].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  }, [activeReportItem]);

  const activeEntry = activeHistoryDesc[reportHistoryIdx] ?? activeHistoryDesc[0] ?? null;

  function openReport(item: ProgressItem) {
    mockAbortRef.current?.abort();
    setMockState({ status: 'idle', progress: 0, activity: '' });
    setDiagError('');
    setReportHistoryIdx(0);
    setReportPaperId(item.paperId);
  }

  function closeReport() {
    mockAbortRef.current?.abort();
    setReportPaperId(null);
  }

  async function handleRunDiagnose(item: ProgressItem, entry: ExamHistoryItem) {
    if (diagLoading) return;
    setDiagLoading(true);
    setDiagError('');
    try {
      const paperMeta = catalog[item.paperId];
      let questionMap = new Map<number, {
        type?: string;
        section?: string;
        question?: string;
        correctAnswer?: unknown;
        points?: number;
        annotations?: Array<{ color?: string; text?: string }>;
      }>();
      const paperRes = await fetch(`/api/papers/${encodeURIComponent(item.paperId)}`, {
        credentials: 'include',
        cache: 'no-store',
      }).catch(() => null);
      if (paperRes?.ok) {
        const paperJson = await paperRes.json().catch(() => null);
        const list = Array.isArray(paperJson?.paper?.questions) ? paperJson.paper.questions : [];
        questionMap = new Map(list.map((q: { id: number }) => [Number(q.id), q]));
      }

      const wrongIds = entry.wrongIds?.length ? entry.wrongIds : item.progress.wrongIds;
      const wrongSet = new Set(wrongIds);
      const guessedCorrectIds = (entry.guessedIds ?? []).filter((id) => !wrongSet.has(id));
      const extractTraps = (anns?: Array<{ color?: string; text?: string }>) =>
        (Array.isArray(anns) ? anns : [])
          .filter((a) => a?.text?.trim())
          .sort((a, b) => (b.color === 'red' ? 1 : 0) - (a.color === 'red' ? 1 : 0))
          .map((a) => a.text!.trim())
          .slice(0, 3);

      const res = await fetch('/api/papers/diagnose', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paperId: item.paperId,
          paperTitle: paperMeta?.title || item.paperId,
          ...(paperMeta?.subject ? { subject: paperMeta.subject } : {}),
          score: entry.score,
          total: entry.total,
          ...(entry.predictedScore !== undefined ? { predictedScore: entry.predictedScore } : {}),
          durationSec: entry.durationSec,
          ...(entry.typeStats ? { typeStats: entry.typeStats } : {}),
          wrongItems: wrongIds.map((id) => {
            const q = questionMap.get(id);
            const traps = extractTraps(q?.annotations);
            const corr = Array.isArray(q?.correctAnswer)
              ? q.correctAnswer.join('、')
              : q?.correctAnswer != null
                ? String(q.correctAnswer)
                : undefined;
            return {
              id,
              type: q?.type?.trim() || 'single-choice',
              ...(q?.section ? { section: q.section } : {}),
              question: q?.question?.trim() || `第 ${id} 题`,
              ...(item.progress.answers?.[String(id)] ? { userAnswer: item.progress.answers[String(id)] } : {}),
              ...(corr ? { correctAnswer: corr } : {}),
              points: Number(q?.points) || 1,
              earned: 0,
              ...(traps.length ? { traps } : {}),
            };
          }),
          ...(guessedCorrectIds.length
            ? {
                guessedCorrectItems: guessedCorrectIds.map((id) => {
                  const q = questionMap.get(id);
                  const traps = extractTraps(q?.annotations);
                  return {
                    id,
                    type: q?.type?.trim() || 'single-choice',
                    ...(q?.section ? { section: q.section } : {}),
                    question: q?.question?.trim() || `第 ${id} 题`,
                    ...(traps.length ? { traps } : {}),
                  };
                }),
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.diagnosis) {
        throw new Error(data?.error || 'AI 深度诊断失败');
      }
      const diagnosis: ExamAiDiagnosis = data.diagnosis;
      const nextHistory = item.progress.history.map((h) =>
        h.date === entry.date && h.score === entry.score && h.total === entry.total && h.durationSec === entry.durationSec
          ? { ...h, aiDiagnosis: diagnosis }
          : h,
      );
      const nextProgress: CanonicalPaperProgress = {
        ...item.progress,
        history: nextHistory,
        updatedAt: Date.now(),
      };
      setItems((prev) =>
        prev.map((row) => (row.paperId === item.paperId ? { ...row, progress: nextProgress } : row)),
      );
      void fetch(`/api/me/progress/${encodeURIComponent(item.paperId)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ progress: nextProgress, mode: 'replace', baseUpdatedAt: item.updatedAt }),
      })
        .then(async (putRes) => {
          if (!putRes.ok) return;
          const putData = await putRes.json().catch(() => null);
          if (putData?.item?.updatedAt) {
            setItems((prev) =>
              prev.map((row) => (row.paperId === item.paperId ? putData.item : row)),
            );
          }
        })
        .catch(() => {});
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : 'AI 深度诊断失败');
    } finally {
      setDiagLoading(false);
    }
  }

  async function handleGenerateVariant(paperId: string, wrongQuestionIds: number[]) {
    if (!wrongQuestionIds.length || mockState.status === 'running') return;
    mockAbortRef.current?.abort();
    const controller = new AbortController();
    mockAbortRef.current = controller;
    setMockState({ status: 'running', progress: 8, activity: '正在提交错题变式卷任务…' });
    try {
      const res = await fetch('/api/papers/mock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePaperId: paperId, wrongQuestionIds }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.jobId) {
        const needsUpgrade = res.status === 402 || data?.code === 'PAYMENT_REQUIRED';
        setMockState({
          status: 'error',
          progress: 0,
          activity: '',
          error: data?.error || '启动错题变式卷失败',
          needsUpgrade,
        });
        return;
      }

      await pollPaperJob({
        jobId: data.jobId,
        signal: controller.signal,
        timeoutMessage: '变式卷生成超时，请稍后在首页查看',
        onUpdate: (job) => {
          if (job.status === 'failed') throw new Error(job.error || '变式卷生成失败');
          if (job.status === 'ready' && (job.paperId || job.paper?.id)) {
            setMockState({
              status: 'ready',
              progress: 100,
              activity: '变式卷已就绪',
              paperId: job.paperId || job.paper.id,
            });
            return true;
          }
          setMockState((prev) => ({
            ...prev,
            progress: typeof job.progressPercent === 'number'
              ? Math.max(prev.progress, Math.min(99, job.progressPercent))
              : prev.progress,
            activity: job.liveActivity || prev.activity,
          }));
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setMockState({
        status: 'error',
        progress: 0,
        activity: '',
        error: err instanceof Error ? err.message : '变式卷生成失败',
      });
    }
  }

  return (
    <div className="min-h-screen bg-white text-[#0F172A]">
      <Navbar />

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">学习记录</h1>
          {!unauthenticated ? (
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#E2E8F0] px-3 text-xs font-semibold text-[#475569] hover:border-[#2563EB] hover:text-[#2563EB] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              同步刷新
            </button>
          ) : null}
        </div>

        {unauthenticated ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-6 text-center sm:p-10">
            <BookOpen className="mx-auto mb-3 size-8 text-[#2563EB]" />
            <h2 className="text-base font-semibold">登录后跨端同步学习进度与错题</h2>
            <div className="mt-5 flex justify-center gap-3">
              <Link
                href="/login?next=/study"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-[#0F172A] px-5 text-sm font-semibold text-white hover:bg-[#1E293B]"
              >
                立即登录
              </Link>
              <Link
                href="/"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-[#E2E8F0] bg-white px-5 text-sm font-semibold text-[#0F172A] hover:border-[#2563EB]"
              >
                返回首页
              </Link>
            </div>
          </div>
        ) : (
          <>
            {items.length > 0 ? (
              <section className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm tabular-nums">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs font-medium text-[#64748B]">待修复错题</span>
                    <span className={`text-lg font-bold ${totals.wrong > 0 ? 'text-[#DC2626]' : 'text-[#0F172A]'}`}>
                      {totals.wrong}
                    </span>
                    <span className="text-xs text-[#64748B]">题</span>
                  </div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs font-medium text-[#64748B]">已封堵</span>
                    <span className="text-lg font-bold text-[#059669]">{totals.resolved}</span>
                    <span className="text-xs text-[#64748B]">题</span>
                  </div>
                  {totals.due > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
                      <Clock className="size-3.5" aria-hidden="true" />
                      到期复盘 {totals.due} 卷
                    </span>
                  ) : null}
                </div>
                {firstWrongPaper ? (
                  <Link
                    href={`/p/${encodeURIComponent(firstWrongPaper.paperId)}?wrongOnly=1`}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0F172A] px-4 text-xs font-semibold text-white hover:bg-[#1E293B]"
                  >
                    <Play className="size-3.5 fill-current" aria-hidden="true" />
                    一键连刷错题
                  </Link>
                ) : null}
              </section>
            ) : null}

            {weakStreaks.length > 0 ? (
              <div
                role="status"
                className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-xs font-semibold text-amber-900 tabular-nums"
              >
                <span className="inline-flex items-center gap-1.5 text-amber-800">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  连续失分预警
                </span>
                {weakStreaks.map((s) => (
                  <span
                    key={s.type}
                    className="rounded-full border border-amber-200 bg-white px-2.5 py-0.5 text-amber-900"
                  >
                    {s.label} · 连续 {s.streak} 次 &lt;60%（均 {Math.round(s.avgRate * 100)}%）
                  </span>
                ))}
              </div>
            ) : null}

            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <div className="inline-flex rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-1">
                {TABS.map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                        active ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-4 text-xs text-[#475569] tabular-nums">
                <span>试卷 {totals.papers}</span>
                <span>错题 {totals.wrong}</span>
                <span>收藏 {totals.starred}</span>
              </div>
            </div>

            {error ? (
              <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            ) : null}

            {loading && items.length === 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="h-28 animate-pulse rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC]" />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-8 text-center">
                <p className="text-sm font-medium text-[#475569]">
                  {tab === 'wrong'
                    ? '暂无错题记录'
                    : tab === 'starred'
                      ? '暂无收藏题目'
                      : '暂无云端学习记录'}
                </p>
                <Link
                  href="/"
                  className="mt-4 inline-flex h-9 items-center rounded-lg border border-[#E2E8F0] bg-white px-4 text-xs font-semibold text-[#0F172A] hover:border-[#2563EB]"
                >
                  去题库挑一张试卷
                </Link>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {filteredItems.map((item) => {
                  const paper = catalog[item.paperId];
                  const title = paper?.title || item.paperId;
                  const meta = [paper?.subject, paper?.grade].filter(Boolean).join(' · ');
                  const history = item.progress?.history ?? [];
                  const latestHistory = history.length > 0
                    ? history.reduce((best, cur) =>
                        (Date.parse(cur.date) || 0) >= (Date.parse(best.date) || 0) ? cur : best,
                      )
                    : null;
                  const delta = latestHistory
                    ? computePredictionDelta(latestHistory.predictedScore, latestHistory.score)
                    : null;
                  const isDue =
                    item.summary.wrong > 0 &&
                    typeof item.progress?.reviewDueAt === 'number' &&
                    item.progress.reviewDueAt <= nowMs;
                  const resolvedCount = item.progress?.resolvedWrongIds?.length ?? 0;

                  return (
                    <article
                      key={item.paperId}
                      className="flex flex-col justify-between gap-3 rounded-2xl border border-[#E2E8F0] bg-white p-4 transition-colors hover:border-[#93C5FD]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/p/${encodeURIComponent(item.paperId)}`}
                            className="min-w-0 flex-1 truncate text-sm font-semibold text-[#0F172A] hover:text-[#2563EB]"
                            title={title}
                          >
                            {title}
                          </Link>
                          {isDue ? (
                            <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              到期复盘
                            </span>
                          ) : null}
                        </div>
                        {meta ? <p className="mt-0.5 truncate text-xs text-[#64748B]">{meta}</p> : null}

                        {latestHistory ? (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                            <span className="rounded-md bg-[#F8FAFC] px-2 py-0.5 font-semibold text-[#0F172A] ring-1 ring-inset ring-[#E2E8F0]">
                              {roundScore(latestHistory.score)}/{roundScore(latestHistory.total)} 分
                            </span>
                            {delta ? (
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${deltaToneClass(delta.status)}`}
                              >
                                {delta.status === 'exact' ? '精准' : delta.label}
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#475569] tabular-nums">
                          <span>
                            已答 {item.summary.answered}
                            {paper?.questionCount ? `/${paper.questionCount}` : ''}
                          </span>
                          {item.summary.wrong > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[#DC2626]">
                              <XCircle className="size-3.5" aria-hidden="true" />
                              错题 {item.summary.wrong}
                            </span>
                          ) : null}
                          {resolvedCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="size-3" aria-hidden="true" />
                              已封堵 {resolvedCount}
                            </span>
                          ) : null}
                          {item.summary.starred > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[#CA8A04]">
                              <Star className="size-3.5" aria-hidden="true" />
                              收藏 {item.summary.starred}
                            </span>
                          ) : null}
                          <span className="text-[#94A3B8]">{formatUpdatedAt(item.updatedAt)}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5F9] pt-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.summary.wrong > 0 ? (
                            <Link
                              href={`/p/${encodeURIComponent(item.paperId)}?wrongOnly=1`}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                            >
                              连刷错题
                            </Link>
                          ) : null}
                          {history.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => openReport(item)}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-xs font-semibold text-[#0F172A] hover:border-[#2563EB] hover:bg-[#EFF6FF] hover:text-[#2563EB]"
                            >
                              <BarChart3 className="size-3.5" aria-hidden="true" />
                              查看诊断
                            </button>
                          ) : null}
                        </div>
                        <Link
                          href={`/p/${encodeURIComponent(item.paperId)}`}
                          aria-label={`进入 ${title}`}
                          className="inline-flex h-7 items-center gap-0.5 text-xs font-medium text-[#64748B] hover:text-[#2563EB]"
                        >
                          打开
                          <ChevronRight className="size-3.5" aria-hidden="true" />
                        </Link>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {activeReportItem && activeEntry ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeReport();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="考情诊断报告"
            className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-[#0F172A]">
                  {catalog[activeReportItem.paperId]?.title || activeReportItem.paperId}
                </h2>
              </div>
              <button
                type="button"
                aria-label="关闭诊断"
                onClick={closeReport}
                className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto px-5 py-4">
              {activeHistoryDesc.length > 1 ? (
                <div className="flex flex-wrap gap-1.5">
                  {activeHistoryDesc.slice(0, 6).map((h, idx) => (
                    <button
                      key={`${h.date}-${idx}`}
                      type="button"
                      onClick={() => {
                        setDiagError('');
                        setReportHistoryIdx(idx);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums ${
                        idx === reportHistoryIdx
                          ? 'border-[#93C5FD] bg-[#DBEAFE] text-[#1D4ED8]'
                          : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#CBD5E1]'
                      }`}
                    >
                      {h.mode === 'practice' ? '刷题' : '模考'} {roundScore(h.score)}分 · {formatIsoShort(h.date)}
                    </button>
                  ))}
                </div>
              ) : null}

              {(() => {
                const delta = computePredictionDelta(activeEntry.predictedScore, activeEntry.score);
                const acc =
                  activeEntry.total > 0
                    ? Math.round(Math.max(0, Math.min(1, activeEntry.score / activeEntry.total)) * 100)
                    : 0;
                const breakdown = activeEntry.typeStats ? buildTypeBreakdown(activeEntry.typeStats) : [];
                const wrongIdsForMock =
                  activeEntry.wrongIds && activeEntry.wrongIds.length > 0
                    ? activeEntry.wrongIds
                    : activeReportItem.progress.wrongIds;
                const resolvedCount = activeReportItem.progress.resolvedWrongIds?.length ?? 0;

                return (
                  <>
                    <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                      <div>
                        <div className="flex items-baseline gap-1.5 tabular-nums">
                          <span className="text-3xl font-extrabold text-[#0F172A]">
                            {roundScore(activeEntry.score)}
                          </span>
                          <span className="text-sm font-semibold text-[#64748B]">
                            / {roundScore(activeEntry.total)} 分
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-[#475569] tabular-nums">
                          <span>{activeEntry.mode === 'practice' ? '刷题' : '模拟考'}</span>
                          <span>得分率 {acc}%</span>
                          <span>用时 {formatDuration(activeEntry.durationSec)}</span>
                          {resolvedCount > 0 ? <span className="text-[#059669]">已封堵 {resolvedCount}</span> : null}
                        </div>
                      </div>
                      {delta ? (
                        <span
                          className={`rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums ${deltaToneClass(delta.status)}`}
                        >
                          自评 {delta.predicted} vs 实得 {delta.actual} · {delta.status === 'exact' ? '精准命中' : delta.label}
                        </span>
                      ) : activeReportItem.summary.wrong === 0 ? (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                          错题已清零
                        </span>
                      ) : null}
                    </div>

                    {breakdown.length > 0 ? (
                      <section className="space-y-2.5">
                        <h3 className="text-xs font-bold text-[#475569]">题型得分</h3>
                        <div className="space-y-2">
                          {breakdown.map((row) => {
                            const pct = Math.round(row.rate * 100);
                            const barColor =
                              row.rate >= 0.8 ? 'bg-emerald-600' : row.rate < 0.6 ? 'bg-red-600' : 'bg-[#2563EB]';
                            return (
                              <div key={row.type} className="space-y-1 text-xs tabular-nums">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-[#0F172A]">
                                    {row.label} ({row.count})
                                  </span>
                                  <span className="flex items-center gap-2 text-[#475569]">
                                    <span>
                                      {row.earned}/{row.total}
                                    </span>
                                    {row.lost > 0 ? (
                                      <span className="font-semibold text-[#DC2626]">-{row.lost}</span>
                                    ) : null}
                                    <span>{pct}%</span>
                                  </span>
                                </div>
                                <div className="h-2 overflow-hidden rounded-full bg-[#E2E8F0]">
                                  <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ) : null}

                    <section className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold text-[#475569]">AI 深度诊断</h3>
                        <button
                          type="button"
                          disabled={diagLoading || !(activeEntry.total > 0)}
                          onClick={() => void handleRunDiagnose(activeReportItem, activeEntry)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 text-xs font-semibold text-[#0F172A] hover:border-[#2563EB] hover:text-[#2563EB] disabled:opacity-50"
                        >
                          <Sparkles className="size-3" aria-hidden="true" />
                          {diagLoading ? '诊断中…' : activeEntry.aiDiagnosis ? '重新诊断' : '生成诊断'}
                        </button>
                      </div>
                      {activeEntry.aiDiagnosis ? (
                        <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs">
                          {activeEntry.aiDiagnosis.summary ? (
                            <p className="font-semibold leading-relaxed text-[#0F172A]">
                              {activeEntry.aiDiagnosis.summary}
                            </p>
                          ) : null}
                          {activeEntry.aiDiagnosis.actions.length > 0 ? (
                            <ol className="list-decimal space-y-1 pl-4 leading-relaxed text-[#475569]">
                              {activeEntry.aiDiagnosis.actions.slice(0, 3).map((act, i) => (
                                <li key={i}>{act}</li>
                              ))}
                            </ol>
                          ) : null}
                          {activeEntry.aiDiagnosis.traps.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {activeEntry.aiDiagnosis.traps.map((trap, i) => (
                                <span
                                  key={i}
                                  className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] text-red-800"
                                >
                                  {trap}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {diagError ? (
                        <p role="alert" className="text-xs text-red-600">
                          {diagError}
                        </p>
                      ) : null}
                    </section>

                    {mockState.status === 'running' ? (
                      <div className="space-y-1.5 rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                        <div className="flex items-center justify-between gap-2 font-semibold tabular-nums">
                          <span className="truncate">{mockState.activity || '正在生成错题变式卷…'}</span>
                          <span>{Math.round(mockState.progress)}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-blue-100">
                          <div
                            className="h-full rounded-full bg-[#2563EB] transition-all"
                            style={{ width: `${mockState.progress}%` }}
                          />
                        </div>
                      </div>
                    ) : null}

                    {mockState.status === 'error' && mockState.error ? (
                      <p role="alert" className="text-xs text-red-600">
                        {mockState.error}
                        {mockState.needsUpgrade ? (
                          <Link href="/pricing" className="ml-2 font-semibold text-[#2563EB] underline">
                            前往开通 / 补充点数
                          </Link>
                        ) : null}
                      </p>
                    ) : null}

                    {mockState.status === 'ready' && mockState.paperId ? (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
                        <span>错题变式卷已就绪</span>
                        <Link
                          href={`/p/${encodeURIComponent(mockState.paperId)}`}
                          className="rounded-lg bg-emerald-700 px-3 py-1 text-white hover:bg-emerald-800"
                        >
                          立即作答
                        </Link>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-3">
                      <button
                        type="button"
                        onClick={() =>
                          downloadStudyPoster({
                            paperId: activeReportItem.paperId,
                            title: catalog[activeReportItem.paperId]?.title || activeReportItem.paperId,
                            subject: catalog[activeReportItem.paperId]?.subject,
                            entry: activeEntry,
                            wrongCount: activeReportItem.summary.wrong,
                            resolvedCount,
                          })
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-white px-3.5 text-xs font-semibold text-[#0F172A] hover:border-[#2563EB] hover:text-[#2563EB]"
                      >
                        <Download className="size-3.5" aria-hidden="true" />
                        生成战报图
                      </button>
                      {wrongIdsForMock.length > 0 ? (
                        <button
                          type="button"
                          disabled={mockState.status === 'running'}
                          onClick={() => void handleGenerateVariant(activeReportItem.paperId, wrongIdsForMock)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0F172A] px-3.5 text-xs font-semibold text-white hover:bg-[#1E293B] disabled:opacity-50"
                        >
                          <Sparkles className="size-3.5" aria-hidden="true" />
                          {mockState.status === 'running' ? '生成中…' : '一键出错题变式卷'}
                        </button>
                      ) : null}
                      {activeReportItem.summary.wrong > 0 ? (
                        <Link
                          href={`/p/${encodeURIComponent(activeReportItem.paperId)}?wrongOnly=1`}
                          className="ml-auto inline-flex h-9 items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                        >
                          连刷错题
                        </Link>
                      ) : null}
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
