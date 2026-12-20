/** Registry-owned provenance, copied here to keep Skills' wire independent of Registry's module graph. */
import { z } from 'zod';

const text = z.string().min(1);
const registryOrigin = z.strictObject({
  source: z.literal('registry'),
  publisher: text,
  publisherName: text,
  registryId: text,
  registryName: text,
  itemId: text,
  kind: z.enum(['skill', 'mcp', 'tool', 'plugin', 'artifact']),
  name: text,
  version: z.number().int().min(1),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
});

const publicOrigin = z.strictObject({
  source: z.literal('public'),
  url: z
    .url({ protocol: /^https$/u })
    .max(8192)
    .refine(value => {
      const url = new URL(value);
      return url.username === '' && url.password === '' && url.hash === '' && url.port === '';
    }, 'a public source is HTTPS on 443 without credentials or a fragment')
    .transform(value => {
      const url = new URL(value);
      url.search = '';
      return url.href;
    }),
  namespace: z.string().min(1).max(256),
  revision: z.string().min(1).max(256),
  signedByPerson: z.literal(false),
  sourceKey: z.string().min(1).max(1024),
  kind: z.enum(['skill', 'mcp', 'tool']),
  name: text,
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
  find: z
    .strictObject({
      list: z.string().min(1).max(128),
      name: z.string().min(1).max(80),
      key: z.string().min(1).max(512),
    })
    .optional(),
});

const linkOrigin = registryOrigin.omit({ registryId: true, registryName: true }).extend({
  source: z.literal('link'),
  linkId: text,
  kind: z.enum(['skill', 'mcp']),
});

export const InstalledFromSchema = z.preprocess(
  value => {
    if (typeof value !== 'object' || value === null || Array.isArray(value) || 'source' in value) return value;
    return { ...value, source: 'registry' };
  },
  z.discriminatedUnion('source', [registryOrigin, publicOrigin, linkOrigin]),
);
