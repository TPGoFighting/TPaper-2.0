'use client';

import { useState } from 'react';
import { Navbar } from '@/components/Navbar';
import { HeroSection } from '@/components/HeroSection';
import { TheIdeaSection } from '@/components/TheIdeaSection';
import { BeforeAfterSection } from '@/components/BeforeAfterSection';
import { HowItWorksComic } from '@/components/HowItWorksComic';
import { ExperienceCardsSection } from '@/components/ExperienceCardsSection';
import { FooterCTA } from '@/components/FooterCTA';
import { TestModal } from '@/components/TestModal';
import type { SamplePaper } from '@/lib/sample-papers';

export default function Home() {
  const [activePaper, setActivePaper] = useState<{ id: string; paper?: SamplePaper } | null>(null);

  function openPaper(id = 'calculus-midterm', paper?: SamplePaper) {
    setActivePaper({ id, paper });
  }

  return (
    <div className="flex min-h-screen flex-col bg-white text-slate-900">
      <Navbar onOpenDemo={() => openPaper()} />

      <main className="paper-grid flex-1">
        <HeroSection onPaperReady={openPaper} />
        <BeforeAfterSection />
        <HowItWorksComic />
        <ExperienceCardsSection />
        <TheIdeaSection />
        <FooterCTA onOpenDemo={() => openPaper()} />
      </main>

      {activePaper ? (
        <TestModal key={activePaper.id} paperId={activePaper.id} customPaper={activePaper.paper}
          onClose={() => setActivePaper(null)} />
      ) : null}
    </div>
  );
}
