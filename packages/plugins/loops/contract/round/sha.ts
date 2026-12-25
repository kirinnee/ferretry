import { z } from 'zod';

/** A canonical commit id: lower-case hex, 40 (SHA-1) or 64 (SHA-256) digits. "unknown", a prefix or a branch name is refused. */
export const ShaSchema = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u, 'a full lower-case commit sha');
