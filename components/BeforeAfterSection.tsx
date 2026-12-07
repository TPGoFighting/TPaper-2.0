'use client';

import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, Check, ChevronDown, FileText, RotateCcw, X } from 'lucide-react';

export const demoQuestions = [
  {
    prompt: '若 f(x) = x² + 3x，求 f′(2)。',
    options: ['4', '5', '7', '10'],
    answer: 2,
    explanation: '逐项求导得 f′(x) = 2x + 3。代入 x = 2，得到 2 × 2 + 3 = 7。',
  },
  {
    prompt: '函数 g(x) = x³ 在 x = 1 处的切线斜率是多少？',
    options: ['0', '1', '2', '3'],
    answer: 3,
    explanation: '切线斜率等于该点的导数。g′(x) = 3x²，所以 g′(1) = 3。',
  },
];

export function BeforeAfterSection() {
  const [active, setActive] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number | undefined>>({});
  const [expanded, setExpanded] = useState(false);
  const reduced = useReducedMotion();
  const question = demoQuestions[active];
  const selected = answers[active];

  return (
    <section id="before-after" className="scroll-mt-24 border-t border-slate-200 bg-white py-12 sm:py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <h2 className="mb-7 text-3xl font-bold tracking-tight sm:mb-9 sm:text-4xl">从纸面到在线作答</h2>
        <div className="grid items-stretch gap-4 md:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-700">
              <FileText className="size-4 text-slate-500" aria-hidden="true" /> 转换前：静态 PDF / 扫描件
            </h3>
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-6">
              <p className="border-b border-slate-200 pb-3 text-center font-semibold">微积分练习卷</p>
              <ol className="mt-4 space-y-4 text-sm leading-6 text-slate-700">
                {demoQuestions.map(({ prompt, options }, index) => (
                  <li key={prompt}>
                    <p>{index + 1}. {prompt}</p>
                    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-500">
                      {options.map((option, i) => <span key={option}>{'ABCD'[i]}. {option}</span>)}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          </article>

          <motion.div aria-hidden="true" className="grid place-items-center text-blue-500"
            animate={reduced ? undefined : { opacity: [0.55, 1, 0.55] }}
            transition={{ duration: 2.8, repeat: Infinity }}>
            <ArrowRight className="size-6 rotate-90 md:rotate-0" />
          </motion.div>

          <article className="rounded-2xl border border-blue-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6">
            <h3 className="text-sm font-semibold text-blue-700">转换后：交互式网页试卷</h3>
            <div className="my-4 flex flex-wrap gap-2" role="group" aria-label="选择试做题目">
              {demoQuestions.map(({ prompt }, index) => (
                <button key={prompt} type="button" aria-pressed={index === active}
                  onClick={() => { setActive(index); setExpanded(false); }}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:border-blue-300 aria-pressed:border-blue-200 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">
                  第 {index + 1} 题
                </button>
              ))}
            </div>
            <p id="before-after-question" className="mb-3 text-sm font-semibold leading-6">{question.prompt}</p>
            <div role="group" aria-labelledby="before-after-question" className="grid grid-cols-2 gap-2">
              {question.options.map((option, index) => {
                const chosen = selected === index;
                const correct = question.answer === index;
                const color = chosen
                  ? correct ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'
                  : 'border-slate-200 hover:border-blue-300';
                return (
                  <motion.button key={option} type="button" aria-pressed={chosen}
                    onClick={() => { setAnswers((previous) => ({ ...previous, [active]: index })); setExpanded(true); }}
                    whileTap={reduced ? undefined : { scale: 0.96 }}
                    transition={{ type: 'spring', stiffness: 320, damping: 24 }}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${color}`}>
                    <span className="text-xs font-semibold">{'ABCD'[index]}.</span> {option}
                    {chosen ? correct ? <Check className="ml-auto size-4" aria-hidden="true" /> : <X className="ml-auto size-4" aria-hidden="true" /> : null}
                  </motion.button>
                );
              })}
            </div>
            <div className="mt-4 min-h-8">
              {selected !== undefined ? (
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span role="status" className={selected === question.answer ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>
                    {selected === question.answer ? '回答正确' : '回答错误'}
                  </span>
                  <button type="button" aria-expanded={expanded} aria-controls="before-after-explanation"
                    onClick={() => setExpanded((previous) => !previous)}
                    className="inline-flex items-center gap-1 py-1 font-medium text-orange-700">
                    解析 <ChevronDown aria-hidden="true" className={`size-3.5 motion-safe:transition-transform ${expanded ? 'rotate-180' : ''}`} />
                  </button>
                  <button type="button" onClick={() => {
                    setAnswers((previous) => ({ ...previous, [active]: undefined }));
                    setExpanded(false);
                  }} className="ml-auto inline-flex items-center gap-1 py-1 text-slate-600">
                    <RotateCcw className="size-3.5" aria-hidden="true" /> 重置
                  </button>
                </div>
              ) : null}
              <div id="before-after-explanation" aria-hidden={!expanded} className="mt-2 min-h-[4.5rem]">
                <AnimatePresence initial={false}>
                  {expanded && selected !== undefined ? (
                    <motion.p key={active}
                      initial={reduced ? false : { opacity: 0, clipPath: 'inset(0 0 100% 0)' }}
                      animate={{ opacity: 1, clipPath: 'inset(0 0 0% 0)' }}
                      exit={{ opacity: 0, clipPath: 'inset(0 0 100% 0)' }}
                      transition={{ duration: reduced ? 0 : 0.22 }}
                      className="rounded-lg border border-orange-200 bg-orange-50 px-3 py-2.5 text-sm leading-6 text-slate-700">
                      {question.explanation}
                    </motion.p>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
