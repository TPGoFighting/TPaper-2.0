'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink } from 'lucide-react';

interface DownloadActionsProps {
  apkUrl: string;
  version: string;
  releasePageUrl: string;
  apkSha256: string;
}

export function DownloadActions({ apkUrl, version, releasePageUrl, apkSha256 }: DownloadActionsProps) {
  const [feedback, setFeedback] = useState<'link' | 'checksum' | 'error' | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timeout.current), []);

  async function copyText(text: string, target: 'link' | 'checksum') {
    try {
      await navigator.clipboard.writeText(text);
      clearTimeout(timeout.current);
      setFeedback(target);
      timeout.current = setTimeout(() => setFeedback(null), 2000);
    } catch {
      clearTimeout(timeout.current);
      setFeedback('error');
    }
  }

  return (
    <div className="space-y-3">
      <a href={apkUrl} rel="noopener noreferrer" className="btn-primary w-full text-sm sm:w-fit sm:text-base">
        <Download className="size-5 shrink-0" aria-hidden="true" />
        下载 Android 安装包 (v{version})
      </a>

      <div className="flex flex-wrap gap-2">
        <a href={releasePageUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary px-3 py-2 text-sm">
          <ExternalLink className="size-4" aria-hidden="true" />
          GitHub Releases
        </a>
        <button type="button" onClick={() => copyText(apkUrl, 'link')} className="btn-secondary px-3 py-2 text-sm">
          {feedback === 'link' ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          {feedback === 'link' ? '已复制链接' : '复制链接'}
        </button>
      </div>

      <div className="flex max-w-full items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2 text-xs text-ink-secondary sm:w-fit">
        <span className="shrink-0 font-semibold">SHA-256</span>
        <code className="min-w-0 break-all font-mono">{apkSha256}</code>
        <button
          type="button"
          onClick={() => copyText(apkSha256, 'checksum')}
          className="btn-secondary shrink-0 p-1.5"
          aria-label="复制 SHA-256"
          title="复制 SHA-256"
        >
          {feedback === 'checksum' ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
        </button>
      </div>
      <p role="status" className={feedback === 'error' ? 'text-sm text-ink-secondary' : 'sr-only'}>
        {feedback === 'error' && '无法访问剪贴板，请手动复制。'}
        {feedback === 'link' && '已复制链接'}
        {feedback === 'checksum' && '已复制 SHA-256'}
      </p>
    </div>
  );
}
