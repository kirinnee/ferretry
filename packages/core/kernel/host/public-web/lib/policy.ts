import { z } from 'zod';
import type { PublicWebLimits } from '../../../contract/ports/public-web.ts';

const limitsSchema = z.strictObject({
  maxBytes: z
    .number()
    .int()
    .min(1)
    .max(8 * 1024 * 1024),
  maxHeaderBytes: z
    .number()
    .int()
    .min(1)
    .max(64 * 1024),
  timeoutMs: z.number().int().min(1).max(30_000),
  accept: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[\x20-\x7e]+$/u)
    .optional(),
});

export function webLimits(limits: PublicWebLimits): PublicWebLimits {
  const parsed = limitsSchema.safeParse(limits);
  if (!parsed.success) throw new Error('Public web: invalid read limits.');
  return parsed.data;
}

/** Deliberately does not quote the input: a path/query/userinfo may carry a credential. */
export function webUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > 8192 || !URL.canParse(raw))
    throw new Error('Public web: unusable HTTPS address.');
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    (url.port !== '' && url.port !== '443') ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  )
    throw new Error(`Public web ${url.hostname}: HTTPS on port 443 without credentials or fragments is required.`);
  const name = url.hostname.replace(/\.+$/u, '');
  if (name === '' || !URL.canParse(`https://${name}/`)) throw new Error('Public web: unusable host name.');
  // Reparse trailing-dot numeric spellings before either the resolver or address policy sees them.
  url.hostname = new URL(`https://${name}/`).hostname;
  if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost'))
    throw new Error(`Public web ${url.hostname}: local names are refused.`);
  return url;
}
