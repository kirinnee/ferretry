import { createHash } from 'node:crypto';
import type { EngineFile } from '../engine/catalog.ts';

/**
 * Whether `bytes` are exactly the pinned file: its size AND its SHA-256. For bytes already in memory (a library taken out of
 * Google's wheel); a file on disk is checked by the voice host's bulk lane, a piece at a time (`daemon/adapters/file-proofs.ts`).
 */
export const isPinned = (bytes: Uint8Array, file: Pick<EngineFile, 'bytes' | 'sha256'>): boolean =>
  bytes.byteLength === file.bytes && createHash('sha256').update(bytes).digest('hex') === file.sha256;
