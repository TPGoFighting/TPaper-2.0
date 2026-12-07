'use client';

import Link from 'next/link';
import { BookOpen, ChevronRight, RefreshCw, Star, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navbar } from '../../components/Navbar';

type StudyTab = 'all' | 'wrong' | 'starred';

interface ProgressItem {
  paperId: string;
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

export default function StudyPage() {
  const [tab, setTab] = useState<StudyTab>('all');
  const [items, setItems] = useState<ProgressItem[]>([]);
  const [catalog, setCatalog] = useState<Record<string, PaperCatalogItem>>({});
  const [loading, setLoading] = useState(true);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [error, setError] = useState('');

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
  }, [loadData]);

  const filteredItems = useMemo(() => {
    if (tab === 'wrong') return items.filter((item) => item.summary.wrong > 0);
    if (tab === 'starred') return items.filter((item) => item.summary.starred > 0);
    return items.filter(
      (item) => item.summary.answered > 0 || item.summary.wrong > 0 || item.summary.starred > 0 || item.summary.lastExamAt,
    );
  }, [items, tab]);

  const totals = useMemo(() => {
    let wrong = 0;
    let starred = 0;
    for (const item of items) {
      wrong += item.summary.wrong;
      starred += item.summary.starred;
    }
    return { papers: items.length, wrong, starred };
  }, [items]);

  return (
    <div className="min-h-screen bg-white text-[#0F172A]">
      <Navbar />

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">学习记录</h1>
          </div>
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
            <p className="mt-1.5 text-sm text-[#475569]">网页端与 App 的作答记录、错题本和收藏夹自动云端同步</p>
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
                        active ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#475569] hover:text-[#0F172A]'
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
                  <div key={idx} className="h-24 animate-pulse rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC]" />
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
                  return (
                    <Link
                      key={item.paperId}
                      href={`/p/${encodeURIComponent(item.paperId)}`}
                      className="group flex items-center justify-between gap-4 rounded-2xl border border-[#E2E8F0] bg-white p-4 transition-colors hover:border-[#2563EB]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h2 className="truncate text-sm font-semibold text-[#0F172A] group-hover:text-[#2563EB]">
                            {title}
                          </h2>
                        </div>
                        {meta ? <p className="mt-0.5 truncate text-xs text-[#64748B]">{meta}</p> : null}
                        <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-[#475569] tabular-nums">
                          <span>
                            已答 {item.summary.answered}
                            {paper?.questionCount ? `/${paper.questionCount}` : ''}
                          </span>
                          {item.summary.wrong > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[#DC2626]">
                              <XCircle className="size-3.5" />
                              错题 {item.summary.wrong}
                            </span>
                          ) : null}
                          {item.summary.starred > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[#CA8A04]">
                              <Star className="size-3.5" />
                              收藏 {item.summary.starred}
                            </span>
                          ) : null}
                          <span className="text-[#94A3B8]">{formatUpdatedAt(item.updatedAt)}</span>
                        </div>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-[#94A3B8] group-hover:text-[#2563EB]" />
                    </Link>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
