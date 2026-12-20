/** Facts the installer verified. A public origin never claims a publisher identity or a signature. */
import { z } from 'zod';
import { DaemonIdSchema } from './foreign.ts';
import { RegistryLinkIdSchema } from '../wire.ts';
import {
  RegistryDigestSchema,
  RegistryItemKindSchema,
  RegistryItemNameSchema,
  RegistryLabelSchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
} from './shared-registry.ts';

const signed = z.strictObject({
  source: z.literal('registry'),
  publisher: DaemonIdSchema,
  publisherName: RegistryLabelSchema,
  registryId: SharedRegistryIdSchema,
  registryName: RegistryLabelSchema,
  itemId: SharedRegistryItemIdSchema,
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  version: z.number().int().min(1),
  digest: RegistryDigestSchema,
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
  /** Full commit, exact offered version, or full content hash. A branch is never a pin. */
  revision: z.string().min(1).max(256),
  signedByPerson: z.literal(false),
  /** Stable identity for an update; distinct from the immutable revision and content digest. */
  sourceKey: z.string().min(1).max(1024),
  kind: z.enum(['skill', 'mcp', 'tool']),
  name: RegistryItemNameSchema,
  digest: RegistryDigestSchema,
  /** The original list/key, for Find's installed marker; never an address to fetch. */
  find: z
    .strictObject({
      list: z.string().min(1).max(128),
      name: z.string().min(1).max(80),
      key: z.string().min(1).max(512),
    })
    .optional(),
});

export const RegistryLinkProvenanceSchema = z.strictObject({
  source: z.literal('link'),
  publisher: DaemonIdSchema,
  publisherName: RegistryLabelSchema,
  /** Signed owner-side id; the store fetches by bundleId, which is deliberately absent here. */
  linkId: RegistryLinkIdSchema,
  itemId: SharedRegistryItemIdSchema,
  kind: z.enum(['skill', 'mcp']),
  name: RegistryItemNameSchema,
  version: z.number().int().min(1),
  digest: RegistryDigestSchema,
});

/** Old stored setups omitted this tag; their existing publisher fields still identify a registry origin. */
export const RegistryProvenanceSchema = z.preprocess(
  value => {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && !('source' in value))
      return { ...value, source: 'registry' };
    return value;
  },
  z.discriminatedUnion('source', [signed, publicOrigin, RegistryLinkProvenanceSchema]),
);

export type RegistryProvenance = z.infer<typeof RegistryProvenanceSchema>;
export type RegistrySignedProvenance = Extract<RegistryProvenance, { source: 'registry' }>;
export type RegistryPublicProvenance = Extract<RegistryProvenance, { source: 'public' }>;
export type RegistryLinkProvenance = Extract<RegistryProvenance, { source: 'link' }>;
