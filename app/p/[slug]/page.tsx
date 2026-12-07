import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { resolvePublishedPaper, resolvePublishedPaperHtml } from '@/lib/paper-resolver';
import { PaperViewer } from './paper-viewer';

export const dynamic = 'force-dynamic';

export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const paper = resolvePublishedPaper(slug);
  if (!paper) {
    return { title: '试卷未找到 — tpaper' };
  }
  const title = `${paper.title} — tpaper 交互式试卷`;
  const { description } = paper;
  return {
    title,
    description,
    openGraph: { title, description, type: 'article' },
    twitter: { card: 'summary', title, description },
  };
}

export default async function PublishedPaperPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const paper = resolvePublishedPaper(slug);
  if (!paper) notFound();
  const customHtml = resolvePublishedPaperHtml(slug, paper);
  return <PaperViewer key={slug} paper={paper} customHtml={customHtml} />;
}
