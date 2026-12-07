import { NextResponse } from 'next/server';

const maxEntries = 10_000;
const cleanupIntervalMs = 60_000;
const entries = new Map<string, { timestamps: number[]; expiresAt: number }>();
let nextCleanupAt = 0;

export function checkRateLimit(req: Request, bucket: string, limit: number, windowMs: number): NextResponse | null {
  const ip = req.headers.get('x-forwarded-for')?.split(',', 1)[0]?.trim()
    || req.headers.get('x-real-ip')?.trim()
    || 'unknown';
  const key = `${bucket}:${ip}`;
  const now = Date.now();

  if (now >= nextCleanupAt) {
    for (const [entryKey, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(entryKey);
    }
    nextCleanupAt = now + cleanupIntervalMs;
  }

  const timestamps = entries.get(key)?.timestamps.filter((timestamp) => timestamp > now - windowMs) ?? [];
  if (timestamps.length >= limit) {
    const retryAfterSec = Math.ceil((timestamps[0] + windowMs - now) / 1000);
    return NextResponse.json(
      { success: false, error: '请求过于频繁，请稍后再试' },
      { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
    );
  }

  // Keep the most recently used entries if a burst fills the cache.
  entries.delete(key);
  if (entries.size >= maxEntries) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey !== undefined) entries.delete(oldestKey);
  }
  timestamps.push(now);
  entries.set(key, { timestamps, expiresAt: now + windowMs });
  return null;
}
