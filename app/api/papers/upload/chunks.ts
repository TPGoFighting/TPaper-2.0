import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function isUploadId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
}

export function isChunkCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2000;
}

export function chunkDirectory(uploadId: string) {
  return join(tmpdir(), 'tpaper-chunks', uploadId);
}
