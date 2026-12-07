'use client';

import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, FileInput, BookOpen, PanelsTopLeft, ShieldCheck, Globe, Pause, Play } from 'lucide-react';
import { MascotInteractive } from './MascotInteractive';

const agents = [
  {
    name: 'Ingestion', label: '文档摄入', icon: FileInput, mascot: 'think',
    role: '读取原始文件，提取题目文字、公式与页面内容。',
    tools: 'PDF 文本提取、多模态 OCR', output: '标准化文档与页面素材',
  },
  {
    name: 'Knowledge & Asset', label: '考点与解析', icon: BookOpen, mascot: 'notes',
    role: '识别题型与考点，整理参考答案和分步解析。',
    tools: '多模态模型、LaTeX', output: '题目结构、公式与解答',
  },
  {
    name: 'UX Engineer', label: '交互构建', icon: PanelsTopLeft, mascot: 'notes',
    role: '为题型匹配交互，将答题、计时和判分组装为独立页面。',
    tools: 'HTML、CSS、JavaScript、KaTeX', output: '自适应交互试卷',
  },
  {
    name: 'Browser QA Auditor', label: '质量审计', icon: ShieldCheck, mascot: 'focus',
    role: '核对题目数量、公式闭合和答题交互所需的模块。',
    tools: 'HTML 结构检查、交互契约检查', output: '审计结果与修复后的试卷',
  },
  {
    name: 'Delivery', label: '发布就绪', icon: Globe, mascot: 'like',
    role: '提供可作答的独立页面与单文件导出。',
    tools: '试卷路由、HTML 导出', output: '分享链接与 HTML 文件',
  },
] as const;

export function HowItWorksComic() {
  const [active, setActive] = useState(0);
  const [auto, setAuto] = useState(true);
  const [interacting, setInteracting] = useState(false);
  const [inView, setInView] = useState(false);
  const reduced = useReducedMotion();
  const agent = agents[active];
  const playing = auto && !reduced;

  useEffect(() => {
    if (!playing || interacting || !inView) return;
    const timer = window.setInterval(() => setActive((index) => (index + 1) % agents.length), 4200);
    return () => window.clearInterval(timer);
  }, [playing, interacting, inView]);

  return (
    <motion.section id="how-it-works" className="scroll-mt-24 border-t border-slate-200 bg-slate-50/85 py-12 sm:py-20"
      onViewportEnter={() => setInView(true)} onViewportLeave={() => setInView(false)} viewport={{ amount: 'some' }}
      onHoverStart={() => setInteracting(true)} onHoverEnd={() => setInteracting(false)}>
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-7 flex flex-wrap items-center justify-between gap-3 sm:mb-9">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">5-Agent 自动化流水线</h2>
          {!reduced ? (
            <button type="button" onClick={() => setAuto((previous) => !previous)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:border-blue-300">
              {playing ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
              {playing ? '暂停轮播' : '播放流程'}
            </button>
          ) : null}
        </div>

        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5 sm:gap-3" aria-label="Agent 节点">
          {agents.map(({ name, label, icon: Icon }, index) => (
            <li key={name} className="relative min-w-0">
              <button type="button" aria-pressed={index === active} aria-controls="agent-details"
                onClick={() => { setActive(index); setAuto(false); }}
                className="flex w-full items-center gap-2.5 rounded-[14px] border border-slate-200 bg-white px-3 py-2.5 text-left hover:border-blue-300 aria-pressed:border-blue-300 aria-pressed:bg-blue-50 sm:h-full sm:flex-col sm:items-start sm:gap-1.5 sm:p-3 lg:p-4">
                <Icon className={`size-4 shrink-0 ${index === active ? 'text-blue-700' : 'text-slate-500'}`} aria-hidden="true" />
                <span className="text-sm font-semibold leading-tight">{name}</span>
                <span className="ml-auto shrink-0 text-xs text-slate-600 sm:ml-0">{label}</span>
              </button>
              {index < agents.length - 1 ? (
                <span aria-hidden="true" className={`pointer-events-none absolute -right-3 top-1/2 z-10 hidden -translate-y-1/2 bg-slate-50 text-blue-400 sm:block ${active === index && inView && playing && !interacting ? 'motion-safe:animate-pulse' : ''}`}>
                  <ArrowRight className="size-3" />
                </span>
              ) : null}
            </li>
          ))}
        </ol>

        <div id="agent-details" className="mt-4 grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:min-h-48 sm:grid-cols-[minmax(0,1fr)_8rem] sm:p-6">
          <motion.div key={agent.name} initial={reduced ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : 0.2 }}>
            <h3 className="text-lg font-semibold">{agent.label}</h3>
            <p className="mt-1 text-sm leading-6 text-slate-600">{agent.role}</p>
            <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-slate-500">工具</dt><dd className="mt-0.5 font-medium">{agent.tools}</dd></div>
              <div><dt className="text-xs text-slate-500">产出</dt><dd className="mt-0.5 font-medium">{agent.output}</dd></div>
            </dl>
          </motion.div>
          <div className="justify-self-center"><MascotInteractive state={agent.mascot} size="sm" showSpeech={false} /></div>
        </div>
      </div>
    </motion.section>
  );
}
