'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { MascotInteractive } from './MascotInteractive';

interface FooterCTAProps {
  onOpenDemo?: () => void;
}

export function FooterCTA({ onOpenDemo }: FooterCTAProps) {
  return (
    <footer className="paper-grid border-t border-border">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="flex flex-col items-center py-16 text-center sm:py-24">
          <MascotInteractive state="like" size="md" />

          <h2 className="mt-4 max-w-2xl font-display text-3xl font-bold tracking-tight text-ink sm:text-5xl">
            把你的试卷变成可作答的网页
          </h2>

          {onOpenDemo ? (
            <button type="button" onClick={onOpenDemo} className="btn-primary mt-7 text-sm sm:text-base">
              立即试做
              <ArrowRight aria-hidden="true" className="size-4" />
            </button>
          ) : (
            <Link href="/" className="btn-primary mt-7 text-sm sm:text-base">
              体验网页版
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-border py-6">
          <a href="#top" className="font-display text-lg font-bold tracking-tight text-ink">tpaper</a>

          <nav aria-label="页脚导航" className="flex flex-wrap items-center gap-x-5 gap-y-3 text-sm text-ink-secondary">
            <a href="/#before-after" className="hover:text-blue-accent">核心能力</a>
            <a href="/#how-it-works" className="hover:text-blue-accent">工作流</a>
            <a href="/#experience" className="hover:text-blue-accent">双端体验</a>
            <Link href="/download" className="hover:text-blue-accent">下载 App</Link>
            <a href="#top" className="hover:text-blue-accent">回到顶部</a>
          </nav>
        </div>
      </div>
    </footer>
  );
}
