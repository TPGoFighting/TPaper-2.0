import { Database, FileCode, Minus, Check } from 'lucide-react';
import { MascotInteractive } from './MascotInteractive';

const approaches = [
  {
    title: '传统题库系统', icon: Database, mark: Minus, featured: false,
    items: ['录入题目并维护题库字段', '套用固定答题模板', '在题库平台内发布与作答'],
  },
  {
    title: 'TPaper HTML Artifact', icon: FileCode, mark: Check, featured: true,
    items: ['从原始试卷提取题目、公式与配图', '按题型生成作答、批改和解析交互', '通过独立链接分享或导出单文件 HTML'],
  },
];

export function TheIdeaSection() {
  return (
    <section id="the-idea" className="scroll-mt-24 border-t border-slate-200 bg-white py-12 sm:py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 sm:mb-7">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">每份试卷都是一个独立网页</h2>
          <MascotInteractive state="spark" size="sm" showSpeech={false} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {approaches.map(({ title, icon: Icon, mark: Mark, featured, items }) => (
            <article key={title} className={`rounded-2xl border p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6 ${featured ? 'border-blue-200 bg-blue-50' : 'border-slate-200 bg-white'}`}>
              <h3 className="flex items-center gap-2 text-lg font-semibold">
                <Icon className={`size-5 ${featured ? 'text-blue-600' : 'text-slate-500'}`} aria-hidden="true" />
                {title}
              </h3>
              <ul className="mt-4 space-y-2.5 text-sm text-slate-700">
                {items.map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <Mark className={`size-4 shrink-0 ${featured ? 'text-emerald-700' : 'text-slate-500'}`} aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
