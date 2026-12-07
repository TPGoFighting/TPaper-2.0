'use client';

import { motion, useReducedMotion } from 'framer-motion';
import { BookOpen, CircleCheck, FileCode } from 'lucide-react';
import type { SamplePaper } from '@/lib/sample-papers';
import { InteractiveDropzone } from './InteractiveDropzone';
import { MascotInteractive } from './MascotInteractive';

interface HeroSectionProps {
  onPaperReady: (paperId: string, customPaper?: SamplePaper) => void;
}

const features = [
  { label: '即时批改', icon: CircleCheck, color: 'bg-emerald-600' },
  { label: '分步解析', icon: BookOpen, color: 'bg-orange-600' },
  { label: '单文件导出', icon: FileCode, color: 'bg-blue-300' },
];

export function HeroSection({ onPaperReady }: HeroSectionProps) {
  const reduced = useReducedMotion();
  const item = {
    hidden: { opacity: 0, y: reduced ? 0 : 12 },
    visible: { opacity: 1, y: 0, transition: { duration: reduced ? 0 : 0.24 } },
  };

  return (
    <section className="px-4 pb-14 pt-12 sm:px-6 sm:pb-20 sm:pt-16 lg:grid lg:min-h-[min(42rem,calc(100svh-5rem))] lg:items-center">
      <motion.div
        initial={reduced ? false : 'hidden'}
        animate="visible"
        variants={{ visible: { transition: { staggerChildren: reduced ? 0 : 0.07 } } }}
        className="mx-auto grid w-full max-w-6xl items-center gap-8 lg:grid-cols-2 lg:gap-12"
      >
        <div className="min-w-0">
          <motion.h1 variants={item} className="font-display text-[clamp(1.85rem,6vw,3.5rem)] font-extrabold leading-[1.22] tracking-tight">
            <span className="block">把任意试卷变成</span>
            <span className="mt-1 inline-block rounded-lg bg-blue-100 px-2 pb-1">交互式答题网页</span>
          </motion.h1>
          <motion.p variants={item} className="mt-5 max-w-md text-base leading-7 text-slate-600 sm:text-lg">
            上传试卷或粘贴题目，AI 自动生成可作答、批改和分享的独立网页。
          </motion.p>
          <motion.ul variants={item} className="mt-5 flex flex-wrap gap-2">
            {features.map(({ label, icon: Icon, color }) => (
              <li key={label} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700">
                <span aria-hidden="true" className={`size-1.5 rounded-full ${color}`} />
                <Icon className="size-3.5" aria-hidden="true" />
                {label}
              </li>
            ))}
          </motion.ul>
          <motion.div variants={item} className="mt-4 hidden md:block">
            <MascotInteractive state="greet" size="md" showSpeech={false} />
          </motion.div>
        </div>
        <motion.div variants={item} className="min-w-0">
          <InteractiveDropzone onPaperReady={onPaperReady} />
        </motion.div>
      </motion.div>
    </section>
  );
}
