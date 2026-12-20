import { z } from 'zod';
import { canonicalJson } from '@ferretry/std';
import {
  REGISTRY_PUBLISHED_KINDS,
  RegistryDigestSchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
} from '../wire.ts';
import { DaemonIdSchema, InstantSchema } from '../wire/foreign.ts';

/** The four things a registry lists. An MCP App is an MCP server with screens. */
export const RegistryPublishedKindSchema = z.enum(REGISTRY_PUBLISHED_KINDS);
export type RegistryPublishedKind = z.infer<typeof RegistryPublishedKindSchema>;

/** A provider key, rather than a centrally maintained list of part kinds. */
export const RegistryPartKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)
  .max(128);

/** Origin is a fact about the bytes, independent of the place an item is installed. */
export const RegistrySourceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('registry'),
    publisher: DaemonIdSchema,
    registryId: SharedRegistryIdSchema,
    itemId: SharedRegistryItemIdSchema,
    version: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal('public'),
    url: z
      .url({ protocol: /^https?$/u })
      .refine(
        value => URL.canParse(value) && new URL(value).username === '' && new URL(value).password === '',
        'a public source address has no username or password',
      ),
    namespace: z.string().min(1).max(256),
    /** An exact version or commit, resolved before the review; never a moving tag. */
    revision: z.string().min(1).max(256),
    signedByPerson: z.literal(false),
  }),
]);
export type RegistrySource = z.infer<typeof RegistrySourceSchema>;

export const RegistryPinSchema = z.strictObject({
  digest: RegistryDigestSchema,
  size: z.number().int().positive(),
  publishedAt: InstantSchema,
});
export type RegistryPin = z.infer<typeof RegistryPinSchema>;

/** Each owner parses its payload before preparing a review or a write. No executable callback crosses the wire. */
export const RegistryPartPayloadSchema = z
  .unknown()
  .check(ctx => {
    const encoded = canonicalJson(ctx.value);
    if (!encoded.ok) ctx.issues.push({ code: 'custom', message: encoded.reason, input: ctx.value });
  })
  .pipe(z.json());

export const RegistryPartSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u),
  kind: RegistryPartKindSchema,
  name: z.string().min(1).max(256),
  payload: RegistryPartPayloadSchema,
});
export type RegistryPart = z.infer<typeof RegistryPartSchema>;

export const REGISTRY_PACKAGE_MAX_PARTS = 32;
export const REGISTRY_PACKAGE_MAX_BYTES = 2 * 1024 * 1024;

/** One review and one transaction cover every part, including a tool's skill. */
export const RegistryPackageSchema = z
  .strictObject({
    source: RegistrySourceSchema,
    pin: RegistryPinSchema,
    license: z.string().min(1).max(256),
    parts: z.array(RegistryPartSchema).min(1).max(REGISTRY_PACKAGE_MAX_PARTS),
  })
  .check(ctx => {
    const ids = ctx.value.parts.map(part => part.id);
    if (new Set(ids).size !== ids.length)
      ctx.issues.push({ code: 'custom', message: 'part ids must be unique', input: ctx.value });
    const encoded = canonicalJson(ctx.value);
    if (!encoded.ok || new TextEncoder().encode(encoded.text).length > REGISTRY_PACKAGE_MAX_BYTES)
      ctx.issues.push({ code: 'custom', message: 'a package is at most 2 MiB of canonical JSON', input: ctx.value });
  });
export type RegistryPackage = z.infer<typeof RegistryPackageSchema>;

/** Portable bytes never refer to this machine's paths or its secret-store mappings. Names of slots remain plain names. */
export function portableSourceRefusal(value: unknown): string | undefined {
  const strings = (item: unknown): string[] =>
    typeof item === 'string'
      ? [item]
      : item !== null && typeof item === 'object'
        ? Object.values(item).flatMap(strings)
        : [];
  for (const text of strings(value)) {
    if (/\$\{secret:/u.test(text)) return 'A shared tool source carries slot names only, never local secret mappings.';
    if (/(?:^|[\s"'=(:])(?:\/(?!\/)[^\s"']|[A-Za-z]:[\\/]|~[\\/]|(?:path|file):)/u.test(text))
      return 'A shared tool source cannot carry a path on this machine; use remote pinned flakes and relative skill paths.';
  }
  return undefined;
}
