import { z } from 'zod';
import { isIP } from 'node:net';
import type { PublicWebLimits } from '../../../contract/ports/public-web.ts';

/** A declaration is a name, never a URL, port, IP, wildcard or trailing-dot spelling. */
const allowedHostSchema = z
  .string()
  .min(1)
  .max(253)
  .transform((value, ctx) => {
    try {
      const parsed = new URL(`https://${value}/`);
      const url = webUrl(parsed.href);
      if (
        /[/:*?#@\\\s]/u.test(value) ||
        [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        parsed.hostname.endsWith('.') ||
        url.hostname.length > 253 ||
        url.pathname !== '/' ||
        url.search !== '' ||
        isIP(url.hostname) !== 0
      )
        throw new Error('not an exact DNS name');
      return url.hostname;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'an exact DNS host is required' });
      return z.NEVER;
    }
  });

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
  allowedHosts: z.array(allowedHostSchema).max(16).optional(),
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
