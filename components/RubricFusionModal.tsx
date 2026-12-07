'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Layers, Loader2, Search, Sparkles, X } from 'lucide-react';
import { getQuestionTypeLabel, QUESTION_TYPE_ORDER } from '@/lib/exam-report';
import type { MockDifficulty } from '@/lib/sample-papers';

export type RubricQuestionType = 'single-choice' | 'multiple-choice' | 'fill-blank' | 'long-answer';

export interface ExamRubricTypeMix {
  type: RubricQuestionType;
  count: number;
  pointsEach: number;
  weightPercent: number;
}

export interface ExamRubricSectionWeight {
  title: string;
  weightPercent: number;
  sampleTopics: string[];
}

export interface ExamRubric {
  sourcePaperIds: string[];
  sourceTitles: string[];
  subject: string;
  grade: string;
  questionCount: number;
  totalPoints: number;
  durationMinutes: number;
  typeMix: ExamRubricTypeMix[];
  sectionWeights: ExamRubricSectionWeight[];
  difficultyMix: { easy: number; medium: number; hard: number };
  styleNotes: string[];
  note?: string;
}

export interface RubricPaperOption {
  id: string;
  title: string;
  subject: string;
  questionCount: number;
  isSample?: boolean;
}

interface RubricFusionModalProps {
  open: boolean;
  onClose: () => void;
  initialPapers?: RubricPaperOption[];
  defaultDifficulty?: MockDifficulty;
  onJobStarted: (job: { jobId: string; fileName: string }) => void;
}

const MIN_PAPERS = 2;
const MAX_PAPERS = 5;
const MAX_TOTAL_QUESTIONS = 50;

function normalizeDifficultyMix(raw: { easy: number; medium: number; hard: number }) {
  const e = Math.max(0, Number(raw.easy) || 0);
  const m = Math.max(0, Number(raw.medium) || 0);
  const h = Math.max(0, Number(raw.hard) || 0);
  const sum = e + m + h;
  if (sum <= 0) return { easy: 30, medium: 50, hard: 20 };
  const easy = Math.round((e / sum) * 100);
  const hard = Math.round((h / sum) * 100);
  const medium = Math.max(0, 100 - easy - hard);
  return { easy, medium, hard };
}

function inferDifficulty(mix: { easy: number; medium: number; hard: number }): MockDifficulty {
  if (mix.hard >= 40) return 'hard';
  if (mix.easy >= 45 && mix.hard <= 20) return 'easy';
  return 'standard';
}

function clampInt(value: string, min: number, max: number): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return min;
  return Math.max(min, Math.min(max, parsed));
}

export function RubricFusionModal({
  open,
  onClose,
  initialPapers,
  defaultDifficulty = 'standard',
  onJobStarted,
}: RubricFusionModalProps) {
  const [step, setStep] = useState<'select' | 'review'>('select');
  const [papers, setPapers] = useState<RubricPaperOption[]>(initialPapers ?? []);
  const [loadingPapers, setLoadingPapers] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [note, setNote] = useState('');

  const [extracting, setExtracting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [rubricSource, setRubricSource] = useState<'ai' | 'heuristic'>('ai');
  const [rubric, setRubric] = useState<ExamRubric | null>(null);
  const [typeMix, setTypeMix] = useState<ExamRubricTypeMix[]>([]);
  const [difficultyMix, setDifficultyMix] = useState({ easy: 30, medium: 50, hard: 20 });
  const [difficulty, setDifficulty] = useState<MockDifficulty>(defaultDifficulty);
  const [error, setError] = useState('');
  const [needsUpgrade, setNeedsUpgrade] = useState(false);

  useEffect(() => {
    if (initialPapers && initialPapers.length > 0 && papers.length === 0) {
      setPapers(initialPapers);
    }
  }, [initialPapers, papers.length]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNeedsUpgrade(false);
    if (papers.length === 0 && !loadingPapers) {
      setLoadingPapers(true);
      fetch('/api/papers', { cache: 'no-store' })
        .then((res) => res.json())
        .then((data) => {
          if (data?.success && Array.isArray(data.papers)) {
            setPapers(data.papers as RubricPaperOption[]);
          }
        })
        .catch(() => {})
        .finally(() => setLoadingPapers(false));
    }
  }, [open, papers.length, loadingPapers]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !extracting && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, extracting, submitting, onClose]);

  const filteredPapers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return papers.filter(
      (paper) => !q || paper.title.toLowerCase().includes(q) || paper.subject.toLowerCase().includes(q),
    );
  }, [papers, query]);

  const totals = useMemo(() => {
    const questionCount = typeMix.reduce((sum, item) => sum + Math.max(0, item.count), 0);
    const totalPoints = typeMix.reduce((sum, item) => sum + Math.max(0, item.count) * Math.max(0, item.pointsEach), 0);
    return { questionCount, totalPoints };
  }, [typeMix]);

  const normalizedDiff = useMemo(() => normalizeDifficultyMix(difficultyMix), [difficultyMix]);

  const missingTypes = useMemo(() => {
    const present = new Set(typeMix.map((item) => item.type));
    return QUESTION_TYPE_ORDER.filter((type) => !present.has(type));
  }, [typeMix]);

  if (!open) return null;

  function togglePaper(id: string) {
    setError('');
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_PAPERS) return prev;
      return [...prev, id];
    });
  }

  async function handleExtractRubric() {
    if (selectedIds.length < MIN_PAPERS || selectedIds.length > MAX_PAPERS || extracting) return;
    setExtracting(true);
    setError('');
    setNeedsUpgrade(false);
    try {
      const res = await fetch('/api/papers/rubric', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePaperIds: selectedIds,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.rubric) {
        if (res.status === 402 || data?.code === 'PAYMENT_REQUIRED') setNeedsUpgrade(true);
        throw new Error(data?.error || '提取考情 Rubric 失败');
      }
      const next = data.rubric as ExamRubric;
      const mix = Array.isArray(next.typeMix) ? next.typeMix : [];
      const diff = normalizeDifficultyMix(next.difficultyMix ?? { easy: 30, medium: 50, hard: 20 });
      setRubric(next);
      setRubricSource(data.source === 'heuristic' ? 'heuristic' : 'ai');
      setTypeMix(
        mix.map((row) => ({
          type: row.type,
          count: Math.max(0, Math.round(Number(row.count) || 0)),
          pointsEach: Math.max(1, Math.round(Number(row.pointsEach) || 1)),
          weightPercent: Math.max(0, Math.round(Number(row.weightPercent) || 0)),
        })),
      );
      setDifficultyMix(diff);
      setDifficulty(inferDifficulty(diff));
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : '提取考情 Rubric 失败');
    } finally {
      setExtracting(false);
    }
  }

  function updateMixRow(type: RubricQuestionType, field: 'count' | 'pointsEach', raw: string) {
    setError('');
    setTypeMix((prev) =>
      prev.map((row) =>
        row.type === type
          ? { ...row, [field]: clampInt(raw, field === 'count' ? 0 : 1, field === 'count' ? 50 : 100) }
          : row,
      ),
    );
  }

  function addTypeRow(type: RubricQuestionType) {
    setTypeMix((prev) => [
      ...prev,
      {
        type,
        count: type === 'long-answer' ? 2 : 4,
        pointsEach: type === 'long-answer' ? 12 : 4,
        weightPercent: 0,
      },
    ]);
  }

  async function handleGenerateMock() {
    if (!rubric || submitting) return;
    const activeMix = typeMix.filter((row) => row.count > 0);
    if (activeMix.length === 0 || totals.questionCount < 1 || totals.questionCount > MAX_TOTAL_QUESTIONS) {
      setError(`总题数需在 1 到 ${MAX_TOTAL_QUESTIONS} 之间`);
      return;
    }
    setSubmitting(true);
    setError('');
    setNeedsUpgrade(false);
    try {
      const denom = Math.max(1, totals.totalPoints);
      const recomputedMix: ExamRubricTypeMix[] = activeMix.map((row) => ({
        type: row.type,
        count: row.count,
        pointsEach: row.pointsEach,
        weightPercent: Math.round(((row.count * row.pointsEach) / denom) * 100),
      }));
      const editedRubric: ExamRubric = {
        ...rubric,
        sourcePaperIds: selectedIds,
        questionCount: totals.questionCount,
        totalPoints: totals.totalPoints,
        typeMix: recomputedMix,
        difficultyMix: normalizedDiff,
        ...(note.trim() ? { note: note.trim() } : {}),
      };
      const res = await fetch('/api/papers/mock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePaperId: selectedIds[0],
          sourcePaperIds: selectedIds,
          examRubric: editedRubric,
          difficulty,
          scale: 'custom',
          customQuestionCount: totals.questionCount,
          ...(note.trim() ? { focusNote: note.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.jobId) {
        if (res.status === 402 || data?.code === 'PAYMENT_REQUIRED') setNeedsUpgrade(true);
        throw new Error(data?.error || '启动融合预测卷失败');
      }
      onJobStarted({
        jobId: data.jobId,
        fileName: data.fileName || `${rubric.subject || '多卷'}（融合预测卷）`,
      });
      setStep('select');
      setRubric(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动融合预测卷失败');
    } finally {
      setSubmitting(false);
    }
  }

  const busy = extracting || submitting;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多卷考情融合"
        className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white text-[#0F172A] shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#E2E8F0] px-5 py-3.5">
          <div className="flex items-center gap-2">
            {step === 'review' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setStep('select');
                }}
                aria-label="返回重选试卷"
                className="rounded-lg p-1 text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] disabled:opacity-40"
              >
                <ArrowLeft className="size-4" />
              </button>
            ) : (
              <Layers className="size-4 text-[#2563EB]" aria-hidden="true" />
            )}
            <h2 className="text-sm font-bold">{step === 'select' ? '多卷考情融合' : '调整考情 Rubric'}</h2>
            {step === 'select' ? (
              <span className="rounded-full bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-semibold text-[#2563EB] tabular-nums">
                {selectedIds.length} / {MAX_PAPERS}
              </span>
            ) : rubric ? (
              <span className="rounded-full border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] font-semibold text-[#475569]">
                {rubricSource === 'ai' ? 'AI 提取' : '规则汇总'}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="关闭"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A] disabled:opacity-40"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {step === 'select' ? (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-[#94A3B8]" aria-hidden="true" />
                <input
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索试卷或学科（选 2–5 份）"
                  className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] py-2 pl-9 pr-3 text-xs text-[#0F172A] outline-[#2563EB] placeholder:text-[#94A3B8] focus:bg-white"
                />
              </div>

              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {loadingPapers ? (
                  <div className="py-10 text-center text-xs text-[#64748B]">正在加载试卷…</div>
                ) : filteredPapers.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#64748B]">暂无匹配试卷</div>
                ) : (
                  filteredPapers.map((paper) => {
                    const checked = selectedIds.includes(paper.id);
                    const disabled = !checked && selectedIds.length >= MAX_PAPERS;
                    return (
                      <button
                        key={paper.id}
                        type="button"
                        disabled={disabled}
                        aria-pressed={checked}
                        onClick={() => togglePaper(paper.id)}
                        className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-xs transition ${
                          checked
                            ? 'border-[#2563EB] bg-[#EFF6FF] text-[#0F172A]'
                            : 'border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1]'
                        } disabled:cursor-not-allowed disabled:opacity-45`}
                      >
                        <span
                          aria-hidden="true"
                          className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                            checked ? 'border-[#2563EB] bg-[#2563EB] text-white' : 'border-[#CBD5E1] bg-white'
                          }`}
                        >
                          {checked ? <Check className="size-3 stroke-[2.5]" /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{paper.title}</span>
                        <span className="shrink-0 text-[#64748B] tabular-nums">
                          {paper.subject} · {paper.questionCount}题
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <input
                type="text"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={240}
                placeholder="补充命题侧重（可选，如：加大压轴证明与综合计算比重）"
                className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] outline-[#2563EB] placeholder:text-[#94A3B8]"
              />
            </>
          ) : rubric ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 text-xs tabular-nums">
                <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0F172A]">
                  <span>{rubric.subject || '综合'}</span>
                  {rubric.grade ? <span className="text-[#64748B]">· {rubric.grade}</span> : null}
                  <span className="rounded-md bg-white px-2 py-0.5 text-[11px] text-[#475569] ring-1 ring-inset ring-[#E2E8F0]">
                    {selectedIds.length} 卷融合
                  </span>
                </div>
                <div className="flex items-center gap-3 font-semibold text-[#475569]">
                  <span className={totals.questionCount > MAX_TOTAL_QUESTIONS || totals.questionCount < 1 ? 'text-[#DC2626]' : 'text-[#0F172A]'}>
                    {totals.questionCount} 题
                  </span>
                  <span className="text-[#0F172A]">{totals.totalPoints} 分</span>
                  <span>{rubric.durationMinutes} 分钟</span>
                </div>
              </div>

              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-[#475569]">题型配比</h3>
                  {missingTypes.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {missingTypes.map((type) => (
                        <button
                          key={type}
                          type="button"
                          onClick={() => addTypeRow(type)}
                          className="rounded-md border border-dashed border-[#CBD5E1] px-2 py-0.5 text-[11px] font-medium text-[#475569] hover:border-[#2563EB] hover:text-[#2563EB]"
                        >
                          + {getQuestionTypeLabel(type)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="overflow-hidden rounded-xl border border-[#E2E8F0]">
                  <div className="grid grid-cols-[1fr_76px_76px_64px] items-center gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-[11px] font-semibold text-[#64748B]">
                    <span>题型</span>
                    <span className="text-center">题数</span>
                    <span className="text-center">每题分值</span>
                    <span className="text-right">占比</span>
                  </div>
                  <div className="divide-y divide-[#F1F5F9]">
                    {typeMix.map((row) => {
                      const subtotal = row.count * row.pointsEach;
                      const pct = totals.totalPoints > 0 ? Math.round((subtotal / totals.totalPoints) * 100) : 0;
                      return (
                        <div
                          key={row.type}
                          className="grid grid-cols-[1fr_76px_76px_64px] items-center gap-2 px-3 py-2 text-xs tabular-nums"
                        >
                          <span className="font-semibold text-[#0F172A]">{getQuestionTypeLabel(row.type)}</span>
                          <input
                            type="number"
                            min={0}
                            max={50}
                            inputMode="numeric"
                            aria-label={`${getQuestionTypeLabel(row.type)}题数`}
                            value={row.count}
                            onChange={(event) => updateMixRow(row.type, 'count', event.target.value)}
                            className="w-full rounded-lg border border-[#E2E8F0] px-2 py-1 text-center font-semibold outline-[#2563EB]"
                          />
                          <input
                            type="number"
                            min={1}
                            max={100}
                            inputMode="numeric"
                            aria-label={`${getQuestionTypeLabel(row.type)}每题分值`}
                            value={row.pointsEach}
                            onChange={(event) => updateMixRow(row.type, 'pointsEach', event.target.value)}
                            className="w-full rounded-lg border border-[#E2E8F0] px-2 py-1 text-center font-semibold outline-[#2563EB]"
                          />
                          <span className="text-right font-medium text-[#475569]">{pct}%</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <h3 className="font-bold text-[#475569]">难度分布</h3>
                  <span className="text-[11px] font-medium text-[#64748B] tabular-nums">
                    {normalizedDiff.easy}% / {normalizedDiff.medium}% / {normalizedDiff.hard}%
                  </span>
                </div>
                <div className="flex h-2 overflow-hidden rounded-full bg-[#E2E8F0]">
                  <div className="bg-emerald-500" style={{ width: `${normalizedDiff.easy}%` }} />
                  <div className="bg-[#2563EB]" style={{ width: `${normalizedDiff.medium}%` }} />
                  <div className="bg-[#0F172A]" style={{ width: `${normalizedDiff.hard}%` }} />
                </div>
                <div className="grid grid-cols-3 gap-2.5 pt-0.5 text-xs tabular-nums">
                  {([
                    { key: 'easy', label: '基础', dot: 'bg-emerald-500' },
                    { key: 'medium', label: '标准', dot: 'bg-[#2563EB]' },
                    { key: 'hard', label: '拔高', dot: 'bg-[#0F172A]' },
                  ] as const).map((item) => (
                    <label key={item.key} className="space-y-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                      <span className="flex items-center justify-between font-semibold text-[#0F172A]">
                        <span className="inline-flex items-center gap-1.5">
                          <span className={`size-2 rounded-full ${item.dot}`} aria-hidden="true" />
                          {item.label}
                        </span>
                        <span className="text-[#475569]">{normalizedDiff[item.key]}%</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={difficultyMix[item.key]}
                        onChange={(event) => {
                          const next = { ...difficultyMix, [item.key]: Number(event.target.value) };
                          setDifficultyMix(next);
                          setDifficulty(inferDifficulty(normalizeDifficultyMix(next)));
                        }}
                        className="w-full accent-[#2563EB]"
                      />
                    </label>
                  ))}
                </div>
              </section>

              {rubric.sectionWeights.length > 0 ? (
                <section className="space-y-2">
                  <h3 className="text-xs font-bold text-[#475569]">板块权重</h3>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {rubric.sectionWeights.map((sec, idx) => (
                      <div key={`${sec.title}-${idx}`} className="rounded-xl border border-[#E2E8F0] bg-white p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2 tabular-nums">
                          <span className="truncate font-semibold text-[#0F172A]">{sec.title}</span>
                          <span className="shrink-0 font-semibold text-[#2563EB]">{sec.weightPercent}%</span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#F1F5F9]">
                          <div
                            className="h-full rounded-full bg-[#2563EB]"
                            style={{ width: `${Math.max(4, Math.min(100, sec.weightPercent))}%` }}
                          />
                        </div>
                        {sec.sampleTopics.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {sec.sampleTopics.slice(0, 3).map((topic, ti) => (
                              <span
                                key={ti}
                                className="rounded bg-[#F8FAFC] px-1.5 py-0.5 text-[11px] text-[#64748B]"
                              >
                                {topic}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {rubric.styleNotes.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {rubric.styleNotes.slice(0, 4).map((item, idx) => (
                    <span
                      key={idx}
                      className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] text-[#475569]"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-red-600">
              {error}
              {needsUpgrade ? (
                <a href="/pricing" className="ml-2 font-semibold text-[#2563EB] underline">
                  前往开通 / 补充点数
                </a>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          {step === 'select' ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="h-9 rounded-xl border border-[#E2E8F0] bg-white px-4 text-xs font-semibold text-[#475569] hover:text-[#0F172A] disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={selectedIds.length < MIN_PAPERS || selectedIds.length > MAX_PAPERS || extracting}
                onClick={() => void handleExtractRubric()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0F172A] px-4 text-xs font-semibold text-white hover:bg-[#1E293B] disabled:opacity-40"
              >
                {extracting ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Layers className="size-3.5" aria-hidden="true" />
                )}
                <span>{extracting ? '提取中…' : '提取考情 Rubric'}</span>
              </button>
            </>
          ) : (
            <>
              <div className="inline-flex items-center gap-0.5 rounded-lg border border-[#E2E8F0] bg-white p-0.5 text-xs">
                {([
                  { id: 'easy', label: '基础' },
                  { id: 'standard', label: '标准' },
                  { id: 'hard', label: '拔高' },
                ] as const).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDifficulty(item.id)}
                    className={`rounded-md px-2 py-1 font-medium ${
                      difficulty === item.id ? 'bg-[#0F172A] text-white' : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={submitting || totals.questionCount < 1 || totals.questionCount > MAX_TOTAL_QUESTIONS}
                onClick={() => void handleGenerateMock()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2563EB] px-4 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-3.5" aria-hidden="true" />
                )}
                <span>{submitting ? '启动中…' : '生成融合预测卷'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
