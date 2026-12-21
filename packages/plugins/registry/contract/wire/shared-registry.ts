/**
 * Registries: the signed lists of skills and MCP setups one machine shares with people who are not its
 * devices (docs/registry.md). This file is the wire: the frozen item, the manifest that lists items,
 * the signature over it, and the registry FILE a publisher exports and an installer reads.
 *
 * "Registry" already names four other things in this codebase (`registry.ts`, the fleet registry, model
 * registries, the registry subsystem), so everything here is `SharedRegistry*`.
 *
 * ## Everything is signed by the publisher's daemon identity
 *
 * The key whose fingerprint IS the daemon id signs the manifest, and the manifest lists every item
 * version by the SHA-256 of its canonical JSON. So a copy is checkable wherever it came from — a file
 * someone sent, the app's offline copy, a live read — and the subscriber's OWN daemon checks it itself
 * rather than trusting the browser or the file that carried it. The signing and checking live beside the
 * identity code (`@ferretry/relay`, `registry-signature.ts`); this file holds the bytes they agree on.
 *
 * ## No schema here transforms
 *
 * A signature covers the canonical JSON of the PARSED document, so a schema that trimmed, defaulted or
 * coerced a field would make the parsed document differ from the one that was signed — and the two ends
 * would hash different things. Every schema below only accepts or refuses: a string with spaces at its
 * ends is refused, never trimmed. `tests/unit/shared-registry.test.ts` proves a parse returns its input.
 *
 * ## No secret value, no code, no key
 *
 * An MCP setup names a secret only as a WHOLE environment value, `${secret:NAME}`, which the installer
 * maps to one of their own secrets, explicitly, every time. Nothing else may carry `${`: not an
 * argument, not the command, not the address, and not part of a value — so a setup cannot quietly expand
 * the installer's environment into its own program. A value that looks like a raw key is refused by the
 * same rule the MCP forms use ({@link mcpServerRefusal}). An OAuth client secret never travels, not even
 * as a placeholder: the installer signs in themselves.
 */
import { z } from 'zod';
import { canonicalJson } from '@ferretry/std';
import { RegistryPackageSchema } from '../items/package.ts';
import { isCanonicalAssetPath } from './foreign.ts';
import { InstantSchema } from './foreign.ts';
import { DaemonIdSchema } from './foreign.ts';
import { envEntryRefused, firstRefusedWord, refusedLine, SECRET_REFERENCE_SOURCE } from '@ferretry/core-vault/contract';
import { mcpServerRefusal, SessionMcpEnvNameSchema, SessionMcpNameSchema } from './foreign.ts';
import {
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
  RegistryDigestSchema,
  RegistryItemKindSchema,
  RegistryHarnessSchema,
  RegistrySpkiSchema,
  RegistrySignatureSchema,
  type RegistryDigest,
} from '../wire.ts';
export {
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
  RegistryDigestSchema,
  REGISTRY_ITEM_KINDS,
  RegistryItemKindSchema,
  RegistryHarnessSchema,
  RegistrySpkiSchema,
  RegistrySignatureSchema,
  type SharedRegistryId,
  type SharedRegistryItemId,
  type RegistryDigest,
  type RegistryItemKind,
} from '../wire.ts';

// ── Formats and bounds ───────────────────────────────────────────────────────────────────────────

export const SHARED_REGISTRY_MANIFEST_FORMAT = 'ferretry-catalog-manifest' as const;
export const SHARED_REGISTRY_ITEM_FORMAT = 'ferretry-catalog-item' as const;
export const SHARED_REGISTRY_FILE_FORMAT = 'ferretry-catalog-file' as const;

/**
 * The domain label a manifest signature covers. It is new, so a manifest signature can never be replayed
 * as a handshake signature, a rendezvous claim or a secret-import offer — all of which the same identity
 * key also signs, each under its own label.
 */
export const REGISTRY_MANIFEST_SIGNATURE_LABEL = 'ferretry-catalog-manifest-v1' as const;

export const SHARED_REGISTRY_VERSIONS_FORMAT = 'ferretry-catalog-versions' as const;

/** The domain label a version-list signature covers: new, so a manifest signature never verifies as a list or the reverse. */
export const REGISTRY_VERSIONS_SIGNATURE_LABEL = 'ferretry-catalog-versions-v1' as const;

/** Most versions one item keeps. A version past it is refused `items_full`. */
export const REGISTRY_ITEM_MAX_VERSIONS = 1_000;

/** Clone's bounds where Clone has one (docs/cross-daemon.md §3a). */
export const REGISTRY_SKILL_FILE_MAX_BYTES = 256 * 1024;
export const REGISTRY_SKILL_MAX_BYTES = 2 * 1024 * 1024;
export const REGISTRY_SKILL_MAX_FILES = 200;
export const REGISTRY_SKILL_PATH_MAX_LENGTH = 512;
export const REGISTRY_SKILL_PATH_MAX_DEPTH = 16;
export const REGISTRY_MAX_ITEMS = 200;
/** A withdrawn item stays listed so an installer can say so; this bounds how many a manifest carries. */
export const REGISTRY_MAX_WITHDRAWN = 1_000;
export const REGISTRY_MCP_MAX_ARGS = 64;
export const REGISTRY_MCP_MAX_ENV = 64;
/** An artifact snapshot's bound (owner decision Q6): the item carries the reference, never the bytes. */
export const REGISTRY_ARTIFACT_MAX_BYTES = 10 * 1024 * 1024;
/**
 * A registry file larger than this is refused before it is parsed. Generous for a hand-sent file of
 * skills and setups; a whole 200-item registry of 2 MiB skills does not fit, and is exported in parts.
 */
export const SHARED_REGISTRY_FILE_MAX_BYTES = 32 * 1024 * 1024;

/** The one file every skill must carry at its root. */
export const REGISTRY_SKILL_ENTRY_FILE = 'SKILL.md';

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

// ── Words a person reads ─────────────────────────────────────────────────────────────────────────

/**
 * Characters that change how text LOOKS without being seen (Trojan Source, CVE-2021-42574): the
 * bidirectional overrides, isolates and marks; zero-width spaces, joiners and the word joiner; the soft
 * hyphen; the line and paragraph separators; the Hangul fillers; variation selectors; tag characters;
 * the byte-order mark; and the interlinear annotation marks. `\p{Cf}` adds every other format
 * character Unicode defines (musical-symbol and Egyptian-hieroglyph format controls among them), so a
 * character added to Unicode later is hidden too; the explicit ranges stay for the ones that are not
 * `Cf`. Written as escapes, so this source never holds one itself.
 *
 * A registry's name is the publisher's own text, shown beside the installer's own label for that
 * publisher. One of these could make "Anthropic" out of other letters, hide the end of a name, or make
 * two different file names look the same in the review \u2014 and the review is the control.
 */
export const HIDDEN_CHARACTER_SOURCE = String.raw`\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}\p{Cf}`;
/**
 * Invisible and text-direction characters, and controls other than a tab, a line break and a carriage
 * return that ends a line — a fresh global matcher each time, since `lastIndex` is state.
 */
export const hiddenCharacters = (): RegExp =>
  // A carriage return is fine before a line feed (a Windows line ending) and hidden anywhere else: in a
  // terminal `rm -rf ~ #\recho hi` shows as `echo hi`.
  new RegExp(
    String.raw`(?:[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F${HIDDEN_CHARACTER_SOURCE}]|\r(?!\n))`,
    'gu',
  );

/**
 * A file's text with each hidden character written as `⟨U+202E⟩`, so the review shows what the file
 * holds rather than what it makes the screen look like (Trojan Source). The install writes the bytes as
 * published; only what a person reads is marked.
 */
export const revealHidden = (text: string): string =>
  text.replace(
    hiddenCharacters(),
    character => `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );

/** C0 and C1 controls, except tab and line feed. */
const CONTROLS = String.raw`\u0000-\u0008\u000B-\u001F\u007F-\u009F`;

/** Anything hidden, any control, a tab or a line break: for one-line text a person reads as a name. */
export const HIDDEN_IN_LINE = new RegExp(String.raw`[${CONTROLS}\u0009\u000A${HIDDEN_CHARACTER_SOURCE}]`, 'u');
/** Anything hidden or any control, but tabs and line breaks are fine: for longer text. */
const HIDDEN_IN_TEXT = new RegExp(`[${CONTROLS}${HIDDEN_CHARACTER_SOURCE}]`, 'u');

const NO_HIDDEN = 'no control, invisible or text-direction characters';

const words = (max: number, hidden: RegExp) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(text => text.trim() === text, 'no spaces at the start or the end')
    .refine(text => !hidden.test(text), NO_HIDDEN);

/** A registry's or a publisher's name, as its publisher wrote it. */
export const RegistryLabelSchema = words(80, HIDDEN_IN_LINE);
/** One line about an item. */
export const RegistrySummarySchema = words(280, HIDDEN_IN_LINE);
/** A registry's description: may hold line breaks. Empty is allowed. */
export const RegistryDescriptionSchema = z.union([z.literal(''), words(2_000, HIDDEN_IN_TEXT)]);

// ── Identifiers ──────────────────────────────────────────────────────────────────────────────────

/**
 * An item's name: the folder a skill installs as, or the name an MCP server is registered under. One
 * plain path segment by construction — a letter or digit first, so never `.` or `..`.
 */
export const RegistryItemNameSchema = SessionMcpNameSchema;
export type RegistryItemName = z.infer<typeof RegistryItemNameSchema>;

export type RegistryHarness = z.infer<typeof RegistryHarnessSchema>;

// ── Items ────────────────────────────────────────────────────────────────────────────────────────

/**
 * One folder or file name inside a skill: ASCII letters, digits, `.`, `_` and `-`, at most 255.
 *
 * An allowlist rather than a list of refusals, because every name outside it is a way for two paths to
 * look alike in the review or land on one file: case folding beyond ASCII (`σ`/`ς`), Unicode
 * normalisation (`é` two ways), invisible characters, and Windows's own rules (a trailing `.` or space,
 * `name::$DATA`). A project install lands in a repository a teammate on Windows may check out, so its
 * reserved device names are refused too.
 */
const SKILL_SEGMENT = /^[A-Za-z0-9._-]{1,255}$/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu;

/** Why one path segment cannot be carried, or `null` when it can. */
const segmentProblem = (segment: string): string | null => {
  if (!SKILL_SEGMENT.test(segment)) return 'a name in this path uses a character other than A-Z, a-z, 0-9, ., _ and -';
  if (segment.endsWith('.')) return `${segment} ends with a dot`;
  // A name a shell glob would hand a program as an option: `rm *` in that folder would read `-rf`.
  if (segment.startsWith('-')) return `${segment} starts with a dash`;
  if (WINDOWS_DEVICE.test(segment)) return `${segment} is a device name on Windows`;
  // A carried `.git` folder is a repository inside the skill: its config can name programs (`fsmonitor`)
  // that any `git` run in that folder starts, with nothing in the review that looks like a script.
  if (segment.toLowerCase() === '.git') return 'a skill cannot carry a .git folder';
  return null;
};

/** One file of a skill, relative to the skill's own folder, carried as text. */
export const RegistrySkillFileSchema = z.strictObject({
  path: z
    .string()
    .max(REGISTRY_SKILL_PATH_MAX_LENGTH)
    .refine(isCanonicalAssetPath, 'a plain relative path inside the skill: no leading /, ~ or $, no . or .., no \\')
    .refine(path => path.split('/').length <= REGISTRY_SKILL_PATH_MAX_DEPTH, 'nested too deep')
    .check(ctx => {
      for (const segment of ctx.value.split('/')) {
        const problem = segmentProblem(segment);
        if (problem === null) continue;
        ctx.issues.push({ code: 'custom', message: problem, input: ctx.value });
        return;
      }
    }),
  content: z.string().refine(content => utf8Length(content) <= REGISTRY_SKILL_FILE_MAX_BYTES, 'larger than 256 KiB'),
});
export type RegistrySkillFile = z.infer<typeof RegistrySkillFileSchema>;

/** How two paths could land on ONE file on a case-insensitive file system. Paths are ASCII, so this is all. */
const collisionKey = (path: string): string => path.toLowerCase();

/**
 * A skill: a folder with `SKILL.md` at its root and up to 200 text files. Every path is written one way,
 * no two land on the same file on any file system the installer might have, and no path is both a file
 * and a folder — so what the review lists is exactly what the installer writes.
 */
export const RegistrySkillSchema = z
  .strictObject({
    files: z.array(RegistrySkillFileSchema).min(1).max(REGISTRY_SKILL_MAX_FILES),
  })
  .check(ctx => {
    const { files } = ctx.value;
    const issue = (message: string) => ctx.issues.push({ code: 'custom', message, input: files, path: ['files'] });
    if (!files.some(file => file.path === REGISTRY_SKILL_ENTRY_FILE))
      issue(`a skill carries ${REGISTRY_SKILL_ENTRY_FILE} at its root`);
    const seen = new Map<string, string>();
    for (const file of files) {
      const key = collisionKey(file.path);
      const earlier = seen.get(key);
      if (earlier !== undefined) {
        issue(
          earlier === file.path
            ? `${file.path} is carried twice`
            : `${earlier} and ${file.path} would be one file on a Mac or on Windows, so neither is carried`,
        );
        return;
      }
      seen.set(key, file.path);
    }
    for (const key of seen.keys()) {
      const segments = key.split('/');
      for (let depth = 1; depth < segments.length; depth += 1) {
        const folder = segments.slice(0, depth).join('/');
        if (seen.has(folder)) {
          issue(`${seen.get(folder)} is both a file and a folder`);
          return;
        }
      }
    }
    // A bare repository needs no `.git` name: a folder holding HEAD with objects/ and refs/ IS one to git,
    // and its config can name programs any `git` run there starts.
    for (const key of seen.keys()) {
      if (key !== 'head' && !key.endsWith('/head')) continue;
      const folder = key.slice(0, -'head'.length);
      const keys = [...seen.keys()];
      if (
        keys.some(other => other.startsWith(`${folder}objects/`)) &&
        keys.some(other => other.startsWith(`${folder}refs/`))
      ) {
        issue(
          `${folder === '' ? 'the skill' : folder.slice(0, -1)} is laid out as a git repository, which a skill cannot carry`,
        );
        return;
      }
    }
    const total = files.reduce((sum, file) => sum + utf8Length(file.content), 0);
    if (total > REGISTRY_SKILL_MAX_BYTES) issue('a skill is at most 2 MiB in total');
  });
export type RegistrySkill = z.infer<typeof RegistrySkillSchema>;

/** A whole environment value that names a secret, and nothing else. */
const WHOLE_SECRET_PLACEHOLDER = new RegExp(`^${SECRET_REFERENCE_SOURCE}$`, 'u');

/** Whether `value` reaches for a substitution of any kind: `${secret:…}`, `${VAR}`, `${VAR:-x}`. */
const substitutes = (value: string): boolean => value.includes('${');

const HTTP_URL = /^https?:\/\/[^\s/?#@]+(?:[/?#][^\s]*)?$/u;

// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference grammar, written out for a person to read
const NO_SUBSTITUTION = 'a secret travels only as a whole environment value, ${secret:NAME}; nothing else may hold ${';
const RAW_KEY =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the reference grammar, written out for a person to read
  'this holds a credential written out, so a registry refuses it rather than hiding it: put the value in the secret store and name it as a whole environment value, ${secret:NAME}, instead';

/**
 * Whether a piece of text a person reads as a command, an address or an id holds a credential: the ONE rule Runtimes
 * hides a flag or an MCP argument by, at its publish strength (at least what Runtimes hides, and what a v4 registry
 * refused), run over the text's words. A registry is read by people who are not your devices, so a credential is
 * REFUSED, never masked: a mask in a shared registry protects nobody. Never repeats the text.
 */
export const holdsCredential = (text: string): boolean => refusedLine(text);

/** One line a person reads as a command, an address or an id. */
const plainLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(text => !HIDDEN_IN_LINE.test(text), NO_HIDDEN)
    .refine(text => !substitutes(text), NO_SUBSTITUTION)
    .refine(text => !holdsCredential(text), RAW_KEY);

/** An argument or a value: tabs and line breaks are fine (the review quotes them), nothing hidden is. */
const plainText = z
  .string()
  .max(4_096)
  .refine(text => !HIDDEN_IN_TEXT.test(text), NO_HIDDEN);

/** A program the installer's runtimes start, with its arguments and environment. */
const RegistryMcpCommandSchema = z.strictObject({
  transport: z.literal('command'),
  command: plainLine(1_024),
  args: z.array(plainText.refine(text => !substitutes(text), NO_SUBSTITUTION)).max(REGISTRY_MCP_MAX_ARGS),
  /** Each value is a literal with no `${` in it, or exactly `${secret:NAME}` — a placeholder the installer fills. */
  env: z
    .record(
      SessionMcpEnvNameSchema,
      plainText.refine(value => !substitutes(value) || WHOLE_SECRET_PLACEHOLDER.test(value), NO_SUBSTITUTION),
    )
    .refine(env => Object.keys(env).length <= REGISTRY_MCP_MAX_ENV, `at most ${REGISTRY_MCP_MAX_ENV} variables`),
});

/** A server the installer's runtimes reach at an address. */
const RegistryMcpUrlSchema = z.strictObject({
  transport: z.literal('url'),
  // A plain pattern rather than `z.url()`, which accepts `javascript:` and `data:`. No user name or
  // password in the address: that is a credential in plain text.
  url: plainLine(2_048).regex(HTTP_URL, 'an http:// or https:// address, with no user name or password in it'),
  /** The installer signs in to it from their own machine (docs/mcp-oauth.md). A token never travels. */
  auth: z.literal('oauth').optional(),
  /** A client registered by hand with the provider. Its client SECRET has no field: it never travels. */
  oauth: z
    .strictObject({
      clientId: plainLine(512),
      callbackPort: z.number().int().min(1024).max(65_535).optional(),
    })
    .optional(),
});

/**
 * One MCP server definition, as McpComponentSchema's fields, minus everything that would carry a
 * credential. Refused when it looks like it holds a raw key: by the rule the MCP forms run, and by the ONE rule
 * Runtimes hides a command-line word by, at its publish strength ({@link firstRefusedWord}, {@link envEntryRefused}),
 * on every argument and every environment value, and the same rule over the command, the address and the OAuth client
 * id ({@link refusedLine}). Both are heuristics; the guarantee is only
 * that no FIELD exists for a secret value, and that `${` reaches nothing but a placeholder the installer fills.
 */
export const RegistryMcpSetupSchema = z
  .discriminatedUnion('transport', [RegistryMcpCommandSchema, RegistryMcpUrlSchema])
  .check(ctx => {
    const setup = ctx.value;
    const issue = (message: string, path: (string | number)[]): void => {
      ctx.issues.push({ code: 'custom', message, input: setup, path });
    };
    if (setup.transport === 'url') {
      if (setup.oauth !== undefined && setup.auth !== 'oauth') issue('"oauth" needs "auth": "oauth"', ['oauth']);
      if (setup.auth === 'oauth' && !setup.url.startsWith('https://'))
        issue('a server signed in to is reached over https://', ['url']);
      return;
    }
    const refusal = mcpServerRefusal('login', setup);
    if (refusal !== null) return issue(refusal, []);
    const args = firstRefusedWord(setup.args, setup.command);
    if (args !== -1) return issue(RAW_KEY, ['args', args]);
    // A placeholder is a NAME, never a key: the one rule skips a whole one itself.
    const name = Object.keys(setup.env).find(key => envEntryRefused(key, setup.env[key] ?? ''));
    if (name !== undefined) issue(`${name}: ${RAW_KEY}`, ['env', name]);
  });
export type RegistryMcpSetup = z.infer<typeof RegistryMcpSetupSchema>;

/** An artifact: a reference to its encrypted snapshot in the hosted store (phase 6), never the bytes. */
export const RegistryArtifactSchema = z.strictObject({
  objectId: z.string().regex(/^[0-9a-f]{32}$/u, 'a 128-bit object id in hex'),
  mediaType: z.string().regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/u, 'a media type'),
  size: z.number().int().min(0).max(REGISTRY_ARTIFACT_MAX_BYTES),
});
export type RegistryArtifact = z.infer<typeof RegistryArtifactSchema>;

const ItemHeadShape = {
  format: z.literal(SHARED_REGISTRY_ITEM_FORMAT),
  version: z.literal(1),
  publisher: DaemonIdSchema,
  registryId: SharedRegistryIdSchema,
  itemId: SharedRegistryItemIdSchema,
  /** 1, 2, 3…: each version is frozen when it is published and never rewritten. */
  itemVersion: z.number().int().min(1),
  name: RegistryItemNameSchema,
  summary: RegistrySummarySchema,
  /** Which harness it is written for. Absent means either. Its manifest line must say the same. */
  harness: RegistryHarnessSchema.optional(),
};

/**
 * One item version, frozen. Its digest — SHA-256 of its canonical JSON — is what the signed manifest
 * lists, so an item is checked by hashing it, wherever it came from.
 */
export const SharedRegistryItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...ItemHeadShape, kind: z.literal('skill'), skill: RegistrySkillSchema }),
  z.strictObject({ ...ItemHeadShape, kind: z.literal('mcp'), mcp: RegistryMcpSetupSchema }),
  z.strictObject({ ...ItemHeadShape, kind: z.literal('artifact'), artifact: RegistryArtifactSchema }),
  z.strictObject({ ...ItemHeadShape, kind: z.literal('tool'), package: RegistryPackageSchema }),
  z.strictObject({ ...ItemHeadShape, kind: z.literal('plugin'), package: RegistryPackageSchema }),
]);
export type SharedRegistryItem = z.infer<typeof SharedRegistryItemSchema>;

/** Review and write payloads need no claimed signer. Unsigned intake never fabricates signed-envelope fields. */
type ReviewPayload<T> = T extends SharedRegistryItem
  ? Omit<T, 'format' | 'version' | 'publisher' | 'registryId' | 'itemId' | 'itemVersion'> & {
      readonly itemVersion?: number;
    }
  : never;
export type RegistryReviewItem = ReviewPayload<SharedRegistryItem>;

// ── Manifests ────────────────────────────────────────────────────────────────────────────────────

/** One line of a manifest: an item version, by its digest. */
export const SharedRegistryManifestEntrySchema = z.strictObject({
  itemId: SharedRegistryItemIdSchema,
  kind: RegistryItemKindSchema,
  name: RegistryItemNameSchema,
  summary: RegistrySummarySchema,
  version: z.number().int().min(1),
  digest: RegistryDigestSchema,
  /** Bytes of the item's canonical JSON, so a reader can refuse an oversized item before fetching it. */
  size: z.number().int().min(1),
  publishedAt: InstantSchema,
  harness: RegistryHarnessSchema.optional(),
});
export type SharedRegistryManifestEntry = z.infer<typeof SharedRegistryManifestEntrySchema>;

export const RegistryVisibilitySchema = z.enum(['members', 'public']);
export type RegistryVisibility = z.infer<typeof RegistryVisibilitySchema>;

/**
 * Everything one registry holds at one revision. The revision only goes up, so a reader that has seen
 * revision 7 refuses a signed revision 6 handed to it later.
 */
export const SharedRegistryManifestSchema = z
  .strictObject({
    format: z.literal(SHARED_REGISTRY_MANIFEST_FORMAT),
    version: z.literal(1),
    publisher: DaemonIdSchema,
    /** The name the publisher gives itself. A reader shows its OWN label for the publisher beside it. */
    publisherName: RegistryLabelSchema,
    registryId: SharedRegistryIdSchema,
    name: RegistryLabelSchema,
    description: RegistryDescriptionSchema,
    visibility: RegistryVisibilitySchema,
    revision: z.number().int().min(1),
    issuedAt: InstantSchema,
    items: z.array(SharedRegistryManifestEntrySchema).max(REGISTRY_MAX_ITEMS),
    /** Items taken out. Installs of them keep working; an installer says they were withdrawn. */
    withdrawn: z
      .array(z.strictObject({ itemId: SharedRegistryItemIdSchema, at: InstantSchema }))
      .max(REGISTRY_MAX_WITHDRAWN),
  })
  .check(ctx => {
    const { items, withdrawn } = ctx.value;
    const issue = (message: string, path: string) =>
      ctx.issues.push({ code: 'custom', message, input: ctx.value, path: [path] });
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const item of items) {
      if (ids.has(item.itemId)) issue(`${item.itemId} is listed twice`, 'items');
      ids.add(item.itemId);
      // Two items of one kind and one name would install over each other.
      const named = `${item.kind}/${item.name}`;
      if (names.has(named)) issue(`two ${item.kind} items are called ${item.name}`, 'items');
      names.add(named);
    }
    const gone = new Set<string>();
    for (const entry of withdrawn) {
      if (ids.has(entry.itemId)) issue(`${entry.itemId} is both listed and withdrawn`, 'withdrawn');
      if (gone.has(entry.itemId)) issue(`${entry.itemId} is withdrawn twice`, 'withdrawn');
      gone.add(entry.itemId);
    }
  });
export type SharedRegistryManifest = z.infer<typeof SharedRegistryManifestSchema>;

/** A manifest with the publisher's public key and its signature (`registry-signature.ts` in `@ferretry/relay`). */
export const SignedRegistryManifestSchema = z.strictObject({
  manifest: SharedRegistryManifestSchema,
  /** The publisher's Ed25519 identity, SubjectPublicKeyInfo DER. Must hash to `manifest.publisher`. */
  spki: RegistrySpkiSchema,
  /** Ed25519 over {@link registryManifestSignedBytes}. */
  sig: RegistrySignatureSchema,
});
export type SignedRegistryManifest = z.infer<typeof SignedRegistryManifestSchema>;

// ── The signed version list of one item in one registry ──────────────────────────────────────────────

/** One version a registry offers: its digest in THIS registry (the signed item names its registry). */
export const SharedRegistryOfferedVersionSchema = z.strictObject({
  version: z.number().int().min(1),
  digest: RegistryDigestSchema,
  size: z.number().int().min(1),
  publishedAt: InstantSchema,
  summary: RegistrySummarySchema,
});
export type SharedRegistryOfferedVersion = z.infer<typeof SharedRegistryOfferedVersionSchema>;

/**
 * The versions of one item a registry offers at one revision. It carries the manifest's `revision` and
 * `issuedAt` and the manifest line's `current`, so a reader proves it belongs to a manifest it holds.
 * It lists only versions the registry may serve (its `sinceVersion`, and those published after it joined, never the ones
 * that already existed then) that are not retired; `current` is always in it.
 */
export const SharedRegistryItemVersionsSchema = z
  .strictObject({
    format: z.literal(SHARED_REGISTRY_VERSIONS_FORMAT),
    version: z.literal(1),
    publisher: DaemonIdSchema,
    registryId: SharedRegistryIdSchema,
    itemId: SharedRegistryItemIdSchema,
    revision: z.number().int().min(1),
    issuedAt: InstantSchema,
    current: z.number().int().min(1),
    offered: z.array(SharedRegistryOfferedVersionSchema).min(1).max(REGISTRY_ITEM_MAX_VERSIONS),
  })
  .check(ctx => {
    const { offered, current } = ctx.value;
    const issue = (message: string) =>
      ctx.issues.push({ code: 'custom', message, input: ctx.value, path: ['offered'] });
    for (let index = 1; index < offered.length; index += 1)
      if ((offered[index]?.version ?? 0) <= (offered[index - 1]?.version ?? 0))
        issue('versions must be listed once each, oldest first');
    if (!offered.some(entry => entry.version === current)) issue('the current version must be offered');
  });
export type SharedRegistryItemVersions = z.infer<typeof SharedRegistryItemVersionsSchema>;

export const SignedRegistryItemVersionsSchema = z.strictObject({
  versions: SharedRegistryItemVersionsSchema,
  /** The publisher's Ed25519 identity, SubjectPublicKeyInfo DER. Must be the manifest's. */
  spki: RegistrySpkiSchema,
  /** Ed25519 over {@link registryVersionsSignedBytes}. */
  sig: RegistrySignatureSchema,
});
export type SignedRegistryItemVersions = z.infer<typeof SignedRegistryItemVersionsSchema>;

// ── The registry file (phase 1: install from a file, no people yet) ─────────────────────────────────

/**
 * A registry exported to a file: the signed manifest and the item versions it lists. Any subset of the
 * listed items may be carried; an item carried must be the version its manifest line names, by the same
 * publisher and registry. Its digest is checked with the signature, by `verifySharedRegistryFile`.
 */
export const SharedRegistryFileSchema = z
  .strictObject({
    format: z.literal(SHARED_REGISTRY_FILE_FORMAT),
    version: z.literal(1),
    exportedAt: InstantSchema,
    signedManifest: SignedRegistryManifestSchema,
    items: z.array(SharedRegistryItemSchema).max(REGISTRY_MAX_ITEMS),
  })
  .check(ctx => {
    const { manifest } = ctx.value.signedManifest;
    const listed = new Map(manifest.items.map(entry => [entry.itemId, entry]));
    const carried = new Set<string>();
    for (const [index, item] of ctx.value.items.entries()) {
      const entry = listed.get(item.itemId);
      const problem = carried.has(item.itemId)
        ? 'is carried twice'
        : item.publisher !== manifest.publisher || item.registryId !== manifest.registryId
          ? 'belongs to another registry'
          : entry === undefined
            ? 'is not listed in the signed manifest'
            : entry.version !== item.itemVersion ||
                entry.kind !== item.kind ||
                entry.name !== item.name ||
                entry.harness !== item.harness
              ? 'is not the version the signed manifest lists'
              : undefined;
      carried.add(item.itemId);
      if (problem !== undefined)
        ctx.issues.push({
          code: 'custom',
          message: `item ${item.name} ${problem}`,
          input: item,
          path: ['items', index],
        });
    }
  });
export type SharedRegistryFile = z.infer<typeof SharedRegistryFileSchema>;

export type SharedRegistryFileReading =
  | { readonly ok: true; readonly file: SharedRegistryFile }
  | { readonly ok: false; readonly reason: string };

/**
 * A registry file's text, read: bounded BEFORE it is parsed, then parsed through the schema. This says
 * nothing about who made it — the signature and digests are checked by `verifySharedRegistryFile`.
 */
export function readSharedRegistryFile(text: string): SharedRegistryFileReading {
  // UTF-8 never takes fewer bytes than UTF-16 code units, so the cheap length refuses first, then the exact one.
  if (text.length > SHARED_REGISTRY_FILE_MAX_BYTES || utf8Length(text) > SHARED_REGISTRY_FILE_MAX_BYTES)
    return { ok: false, reason: 'This registry file is larger than 32 MiB, so it was not read.' };
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'This is not a registry file: it is not JSON.' };
  }
  if (
    typeof document !== 'object' ||
    document === null ||
    (document as { format?: unknown }).format !== SHARED_REGISTRY_FILE_FORMAT
  )
    return { ok: false, reason: 'This is not a registry file.' };
  const parsed = SharedRegistryFileSchema.safeParse(document);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where =
      first === undefined || first.path.length === 0
        ? ''
        : ` (at ${first.path.map(key => revealHidden(String(key)).slice(0, 80)).join('.')})`;
    return {
      ok: false,
      reason: `This registry file cannot be installed from: ${revealHidden(first?.message ?? 'it is malformed').slice(0, 300)}${where}.`,
    };
  }
  return { ok: true, file: parsed.data };
}

// ── The bytes a signature and a digest cover ─────────────────────────────────────────────────────

/** The canonical text a digest or a signature is computed over, or why the document has none. */
export const registryCanonicalText = canonicalJson;

/**
 * What a manifest signature signs: the label, one zero byte, and the 32-byte SHA-256 of the manifest's
 * canonical JSON. The zero byte ends the label, so no label can be another's prefix.
 */
export function registryManifestSignedBytes(manifestSha256: Uint8Array): Uint8Array {
  const label = new TextEncoder().encode(REGISTRY_MANIFEST_SIGNATURE_LABEL);
  const bytes = new Uint8Array(label.length + 1 + manifestSha256.length);
  bytes.set(label, 0);
  bytes[label.length] = 0;
  bytes.set(manifestSha256, label.length + 1);
  return bytes;
}

/** What a version-list signature signs: its own label, one zero byte, and the SHA-256 of the list's canonical JSON. */
export function registryVersionsSignedBytes(versionsSha256: Uint8Array): Uint8Array {
  const label = new TextEncoder().encode(REGISTRY_VERSIONS_SIGNATURE_LABEL);
  const bytes = new Uint8Array(label.length + 1 + versionsSha256.length);
  bytes.set(label, 0);
  bytes[label.length] = 0;
  bytes.set(versionsSha256, label.length + 1);
  return bytes;
}

/** `sha256:<hex>` for a 32-byte digest. */
export function registryDigestOf(sha256: Uint8Array): RegistryDigest {
  return `sha256:${Array.from(sha256, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Every distinct secret an MCP setup asks the installer to fill, in variable-name order. */
export function registrySecretPlaceholders(item: RegistryReviewItem): readonly string[] {
  if (item.kind !== 'mcp' || item.mcp.transport !== 'command') return [];
  const names: string[] = [];
  for (const key of Object.keys(item.mcp.env).toSorted()) {
    const match = WHOLE_SECRET_PLACEHOLDER.exec(item.mcp.env[key] ?? '');
    const name = match?.[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}
