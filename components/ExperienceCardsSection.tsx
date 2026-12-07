'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ChevronLeft, ChevronRight, FileText, Grid2X2, Monitor, Smartphone } from 'lucide-react';
import { SAMPLE_PAPERS } from '@/lib/sample-papers';
import { demoQuestions } from './BeforeAfterSection';
import { MascotInteractive } from './MascotInteractive';

const devices = [
  { id: 'desktop', label: '桌面端', icon: Monitor },
  { id: 'phone', label: '手机端 100dvh 刷题', icon: Smartphone },
] as const;
const featured = Object.values(SAMPLE_PAPERS);
const cardClass = 'group flex min-w-0 items-center gap-3 rounded-[14px] border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-blue-300 hover:shadow-[0_8px_24px_rgba(15,23,42,0.06)] motion-safe:transition-transform motion-safe:hover:-translate-y-0.5';

type RecentPaper = { slug: string; title: string; questionCount?: number };

function readRecentPapers(value: unknown): RecentPaper[] {
  if (!Array.isArray(value)) return [];
  const papers: RecentPaper[] = [];
  const seen = new Set(featured.map(({ id }) => id));
  for (const entry of value) {
    const slug = entry?.slug || entry?.id;
    if (entry?.isSample || typeof slug !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(slug) || seen.has(slug)
      || typeof entry?.title !== 'string' || !entry.title.trim()) continue;
    seen.add(slug);
    papers.push({
      slug,
      title: entry.title,
      questionCount: typeof entry.questionCount === 'number' ? entry.questionCount : undefined,
    });
    if (papers.length === 4) break;
  }
  return papers;
}

export function ExperienceCardsSection() {
  const [device, setDevice] = useState<(typeof devices)[number]['id']>('desktop');
  const [recent, setRecent] = useState<RecentPaper[]>([]);
  const [portal, setPortal] = useState(true);
  const [active, setActive] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number | undefined>>({});
  const reduced = useReducedMotion();
  const isPhone = device === 'phone';
  const question = demoQuestions[active];
  const answeredCount = Object.keys(answers).length;

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/papers', { signal: controller.signal, cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (!controller.signal.aborted && data?.success !== false) {
          setRecent(readRecentPapers(Array.isArray(data) ? data : data?.papers));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const questionPicker = (
    <div className="flex flex-wrap gap-2" aria-label="答题卡" role="group">
      {demoQuestions.map(({ prompt }, index) => (
        <button key={prompt} type="button" aria-label={`第 ${index + 1} 题${answers[index] === undefined ? '' : '，已作答'}`}
          aria-current={(!isPhone || !portal) && index === active ? 'step' : undefined}
          onClick={() => { setActive(index); setPortal(false); }}
          className={`size-8 rounded-lg border text-xs font-semibold aria-[current=step]:border-blue-300 aria-[current=step]:text-blue-700 ${answers[index] === undefined ? 'border-slate-200 bg-white' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
          {index + 1}
        </button>
      ))}
    </div>
  );

  return (
    <section id="experience" className="scroll-mt-24 border-t border-slate-200 bg-white py-12 sm:py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">多端答题体验</h2>
        <div className="mt-5 inline-flex max-w-full gap-1 rounded-xl bg-slate-50 p-1" role="group" aria-label="预览设备">
          {devices.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={device === id} onClick={() => { setDevice(id); if (id === 'phone') setPortal(true); }}
              className="relative inline-flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 aria-pressed:text-blue-700">
              {device === id ? (
                <motion.span layoutId={reduced ? undefined : 'experience-device'} className="absolute inset-0 rounded-lg bg-blue-100"
                  transition={{ type: 'spring', stiffness: 320, damping: 24 }} />
              ) : null}
              <Icon className="relative size-4 shrink-0" aria-hidden="true" />
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <div className="mt-4 grid min-h-[22rem] place-items-center overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 p-3 sm:p-6">
          <AnimatePresence initial={false} mode="wait">
            <motion.div key={device} className={`flex w-full items-center justify-center gap-4 sm:gap-8 ${isPhone ? 'max-w-lg' : 'max-w-2xl'}`}
              initial={reduced ? false : { opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }}
              exit={reduced ? undefined : { opacity: 0 }} transition={{ duration: reduced ? 0 : 0.18 }}>
              <div className={`flex min-w-0 flex-col overflow-hidden border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${isPhone ? 'h-[min(100dvh,20rem)] min-h-64 w-full max-w-[15rem] rounded-[1.75rem]' : 'w-full rounded-2xl'}`}>
                <div className="flex min-w-0 items-center gap-2 border-b border-slate-200 px-3 py-3">
                  {isPhone && !portal ? (
                    <button type="button" title="返回答题大盘" aria-label="返回答题大盘" onClick={() => setPortal(true)}
                      className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-blue-50">
                      <Grid2X2 className="size-4 text-blue-600" aria-hidden="true" />
                    </button>
                  ) : (
                    <FileText className="size-4 shrink-0 text-blue-600" aria-hidden="true" />
                  )}
                  <p className="truncate text-sm font-semibold">微积分练习卷</p>
                  <span className="ml-auto shrink-0 text-xs text-slate-600">{answeredCount} / {demoQuestions.length}</span>
                </div>
                {isPhone && portal ? (
                  <div className="flex flex-1 flex-col justify-center gap-4 overflow-y-auto p-4 text-sm">
                    <h3 className="font-semibold">答题大盘</h3>
                    {questionPicker}
                    <button type="button" onClick={() => setPortal(false)}
                      className="rounded-lg bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-700">
                      {answeredCount ? '继续答题' : '开始练习'}
                    </button>
                  </div>
                ) : (
                  <div className={`grid min-h-0 flex-1 ${isPhone ? '' : 'sm:grid-cols-[7rem_minmax(0,1fr)]'}`}>
                    {!isPhone ? <aside className="border-b border-slate-100 p-3 sm:border-b-0 sm:border-r">{questionPicker}</aside> : null}
                    <div className="flex min-h-0 flex-col overflow-y-auto p-3 sm:p-4">
                      <div key={active}>
                        <p className="mb-3 text-sm font-semibold leading-5">{active + 1}. {question.prompt}</p>
                        <div className="grid grid-cols-2 gap-2">
                          {question.options.map((option, index) => (
                            <button key={option} type="button" aria-pressed={answers[active] === index}
                              onClick={() => setAnswers((previous) => ({ ...previous, [active]: index }))}
                              className="rounded-lg border border-slate-200 px-2 py-1.5 text-left text-xs hover:border-blue-300 aria-pressed:border-blue-300 aria-pressed:bg-blue-50">
                              {'ABCD'[index]}. {option}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="mt-auto flex justify-between gap-2 pt-3">
                        <button type="button" aria-label="上一题" disabled={active === 0}
                          onClick={() => setActive(active - 1)} className="rounded-md border border-slate-200 p-1.5 disabled:opacity-35">
                          <ChevronLeft className="size-4" aria-hidden="true" />
                        </button>
                        <button type="button" aria-label="下一题" disabled={active === demoQuestions.length - 1}
                          onClick={() => setActive(active + 1)} className="rounded-md border border-slate-200 p-1.5 disabled:opacity-35">
                          <ChevronRight className="size-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              {isPhone ? <div className="shrink-0"><MascotInteractive state="phone" size="sm" showSpeech={false} /></div> : null}
            </motion.div>
          </AnimatePresence>
        </div>

        {[
          { heading: '精选试卷', items: featured.map((p) => ({ slug: p.id, title: p.title, questionCount: p.questions.length })) },
          ...(recent.length ? [{ heading: '最近生成', items: recent }] : []),
        ].map(({ heading, items }) => (
          <div key={heading}>
            <h3 className="mb-3 mt-8 text-xl font-semibold">{heading}</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {items.map((paper) => (
                <Link key={paper.slug} href={`/p/${encodeURIComponent(paper.slug)}`} prefetch={false} className={cardClass}>
                  <FileText className="size-5 shrink-0 text-blue-600" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold leading-5">{paper.title}</span>
                    {paper.questionCount !== undefined ? <span className="mt-1 block text-xs text-slate-600">{paper.questionCount} 题</span> : null}
                  </span>
                  <ArrowRight className="size-4 shrink-0 text-slate-500 group-hover:text-blue-600" aria-hidden="true" />
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
