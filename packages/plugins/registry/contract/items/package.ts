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

const FREE_TEXT = new Set(['content', 'describe', 'description', 'summary', 'help', 'title']);
const LOCAL_PATH = /(?:^|[\s"'=(:])(?:\/(?!\/)[^\s"']|[A-Za-z]:[\\/]|~[\\/]|(?:path|file):)/u;
const PERSONAL_FOLDER = /(?:\/(?:home|Users)\/[^/\s]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\)/u;

interface SourceText {
  readonly field: string;
  readonly text: string;
  readonly free: boolean;
}

/** Keep document bytes distinct from the paths and commands that a program uses. */
function sourceTexts(value: unknown, field = 'source', free = false, folder = ''): SourceText[] {
  if (typeof value === 'string') return [{ field, text: value, free }];
  if (Array.isArray(value))
    return value.flatMap((item, index) => sourceTexts(item, `${field}[${index}]`, free, folder));
  if (value === null || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const manifest = record.manifest as Record<string, unknown> | undefined;
  const root =
    typeof manifest?.name === 'string' && typeof manifest.skill === 'string'
      ? `${manifest.name}/${manifest.skill}`
      : folder;
  return Object.entries(record).flatMap(([key, item]) => {
    const label =
      key === 'content' && typeof record.path === 'string'
        ? `${root === '' ? '' : `${root}/`}${record.path}`
        : `${field}.${key}`;
    return sourceTexts(item, label, FREE_TEXT.has(key), root);
  });
}

/** Structured paths and commands must be portable. Prose may describe paths; local secret mappings never travel. */
export function portableSourceRefusal(value: unknown, credential?: (text: string) => boolean): string | undefined {
  for (const entry of sourceTexts(value)) {
    const lines = entry.text.split('\n');
    for (const [index, line] of lines.entries()) {
      const where = `${entry.field}:${index + 1}`;
      if (line.includes('${secret:')) return `${where}: use slot names only, never local secret mappings.`;
      if (!entry.free && LOCAL_PATH.test(line))
        return `${where}: a path on this machine is not portable; use a remote pinned flake or a relative skill path.`;
    }
    if (credential?.(entry.text)) {
      const index = lines.findIndex(line => credential(line));
      return `${entry.field}:${Math.max(0, index) + 1}: use secret names only; remove the raw credential.`;
    }
  }
  return undefined;
}

/** Publisher-only advice. These references in prose neither refuse publication nor affect installation. */
export const personalSourcePaths = (value: unknown): readonly { readonly field: string; readonly line: number }[] =>
  sourceTexts(value).flatMap(entry =>
    entry.free
      ? entry.text
          .split('\n')
          .flatMap((line, index) => (PERSONAL_FOLDER.test(line) ? [{ field: entry.field, line: index + 1 }] : []))
      : [],
  );
