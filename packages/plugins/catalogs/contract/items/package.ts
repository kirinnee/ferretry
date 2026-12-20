import { z } from 'zod';
import { canonicalJson } from '@ferretry/std';
import {
  CATALOG_PUBLISHED_KINDS,
  CatalogDigestSchema,
  SharedCatalogIdSchema,
  SharedCatalogItemIdSchema,
} from '../wire.ts';
import { DaemonIdSchema, InstantSchema } from '../wire/foreign.ts';

/** The four things a registry lists. An MCP App is an MCP server with screens. */
export const CatalogPublishedKindSchema = z.enum(CATALOG_PUBLISHED_KINDS);
export type CatalogPublishedKind = z.infer<typeof CatalogPublishedKindSchema>;

/** A provider key, rather than a centrally maintained list of part kinds. */
export const CatalogPartKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u)
  .max(128);

/** Origin is a fact about the bytes, independent of the place an item is installed. */
export const CatalogSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('registry'),
    publisher: DaemonIdSchema,
    registryId: SharedCatalogIdSchema,
    itemId: SharedCatalogItemIdSchema,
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
export type CatalogSource = z.infer<typeof CatalogSourceSchema>;

export const CatalogPinSchema = z.strictObject({
  digest: CatalogDigestSchema,
  size: z.number().int().positive(),
  publishedAt: InstantSchema,
});
export type CatalogPin = z.infer<typeof CatalogPinSchema>;

/** Each owner parses its payload before preparing a review or a write. No executable callback crosses the wire. */
export const CatalogPartPayloadSchema = z
  .unknown()
  .check(ctx => {
    const encoded = canonicalJson(ctx.value);
    if (!encoded.ok) ctx.issues.push({ code: 'custom', message: encoded.reason, input: ctx.value });
  })
  .pipe(z.json());

export const CatalogPartSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u),
  kind: CatalogPartKindSchema,
  name: z.string().min(1).max(256),
  payload: CatalogPartPayloadSchema,
});
export type CatalogPart = z.infer<typeof CatalogPartSchema>;

export const CATALOG_PACKAGE_MAX_PARTS = 32;
export const CATALOG_PACKAGE_MAX_BYTES = 2 * 1024 * 1024;

/** One review and one transaction cover every part, including a tool's skill. */
export const CatalogPackageSchema = z
  .strictObject({
    source: CatalogSourceSchema,
    pin: CatalogPinSchema,
    license: z.string().min(1).max(256),
    parts: z.array(CatalogPartSchema).min(1).max(CATALOG_PACKAGE_MAX_PARTS),
  })
  .check(ctx => {
    const ids = ctx.value.parts.map(part => part.id);
    if (new Set(ids).size !== ids.length)
      ctx.issues.push({ code: 'custom', message: 'part ids must be unique', input: ctx.value });
    const encoded = canonicalJson(ctx.value);
    if (!encoded.ok || new TextEncoder().encode(encoded.text).length > CATALOG_PACKAGE_MAX_BYTES)
      ctx.issues.push({ code: 'custom', message: 'a package is at most 2 MiB of canonical JSON', input: ctx.value });
  });
export type CatalogPackage = z.infer<typeof CatalogPackageSchema>;
