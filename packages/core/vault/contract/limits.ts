import { defineConfig } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { parseScopedKey, ScopeIdSchema, type SecretScope, SecretScopeSchema } from './secret-scopes.ts';
import { type SecretName, SecretNameSchema } from './secrets.ts';

/**
 * PER-SECRET LIMITS (docs/secrets.md › Per-secret limits): the hosts one secret may be sent to and the programs that may
 * receive it. One file per secret, `config/vault-limits/<NAME>.yaml`:
 *
 *     hosts: [api.groq.com]
 *     programs: [curl]
 *
 * LIMITS BELONG TO THE RESOLVED SECRET (docs/secrets.md › Scopes). A name resolves to ONE scoped secret for a caller
 * (`resolveSecret`: ferret, then project, then machine), and that secret's own limits are the ones that hold, never a
 * wider same-named secret's that it hides. A machine secret's file is `<NAME>.yaml` as it always was; a project's or a
 * ferret's is `project.<id>.<NAME>.yaml` / `ferret.<id>.<NAME>.yaml` (the stored key with its colons as dots: an id has
 * none, so the spelling is one-to-one). A limits file never changes which secret a name resolves to.
 *
 * EMPTY MEANS ANY. A secret with no file, or a file with an empty list, is limited on that axis by nothing, exactly as
 * every secret was before this existed.
 *
 * THE FILE IS NEVER INSIDE THE SEALED VAULT, and it holds names of hosts and programs only, never a value (the config
 * service refuses a raw secret in it like any file). It is a config collection, not a private state file, so the
 * kernel's own rules apply to it unchanged: a broken edit keeps the last good version, and an edit that WIDENS
 * ({@link limitsLoosen}) is held for the owner while the tighter version stays in effect. Narrowing applies at once.
 */

/** A host as `allowedDestination` compares it: lowercase, with its port when written (or a bracketed IPv6 literal). */
const HostSchema = z
  .string()
  .max(255)
  .regex(
    /^(?:\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::[0-9]{1,5})?$/u,
    'a host is lowercase, like api.example.com or localhost:8080, with no scheme or path',
  );

/** A program as one bare command name (`curl`) or one absolute path (`/usr/bin/curl`). Never an argv. */
const ProgramSchema = z
  .string()
  .max(512)
  .regex(
    /^(?:[A-Za-z0-9][A-Za-z0-9._+-]*|\/[^\s\0]+)$/u,
    'a program is one command name like curl, or an absolute path like /usr/bin/curl',
  );

const MAX_LIMIT_ENTRIES = 32;

export const SecretLimitsSchema = z.strictObject({
  hosts: z.array(HostSchema).max(MAX_LIMIT_ENTRIES).readonly().default([]),
  programs: z.array(ProgramSchema).max(MAX_LIMIT_ENTRIES).readonly().default([]),
});
export type SecretLimits = z.output<typeof SecretLimitsSchema>;

/** No limit on either axis. */
export const UNLIMITED: SecretLimits = { hosts: [], programs: [] };

const rule = (name: string, axis: 'hosts' | 'programs', was: readonly string[], now: readonly string[]): string =>
  now.length === 0
    ? `${name}: ${axis === 'hosts' ? 'the host' : 'the program'} limit is cleared, so ${name} could go to any ${axis === 'hosts' ? 'host' : 'program'}`
    : `${name}: ${axis} ${now.filter(entry => !was.includes(entry)).join(', ')} added to the limit`;

/**
 * What an edit WIDENS, in sentences (empty = it only narrows or keeps). `before` is what is in effect, `after` what is
 * asked for; `undefined` is no file at all, which is "any" on both axes.
 *
 * A list that was empty ("any") cannot be widened: every list is a narrowing of it. A non-empty list is widened by
 * clearing it or by naming an entry it did not hold. Removing the file clears both lists.
 */
export function limitsLoosen(
  name: string,
  before: SecretLimits | undefined,
  after: SecretLimits | undefined,
): readonly string[] {
  const was = before ?? UNLIMITED;
  const now = after ?? UNLIMITED;
  const widened: string[] = [];
  for (const axis of ['hosts', 'programs'] as const) {
    if (was[axis].length === 0) continue;
    if (now[axis].length === 0 || now[axis].some(entry => !was[axis].includes(entry)))
      widened.push(rule(name, axis, was[axis], now[axis]));
  }
  return widened;
}

/** The file a stored key's limits live in, without `.yaml`: the machine's plain name, or the scoped key with dots for colons. */
export const limitsFileName = (key: string): string => key.replaceAll(':', '.');

/** The stored key of a listing row (or a limits view): the plain name for the machine, the scoped key for the others. */
export const keyOfRow = (row: {
  readonly name: string;
  readonly scope?: string | undefined;
  readonly scopeId?: string | undefined;
}): string =>
  row.scope === undefined || row.scope === 'machine' || row.scopeId === undefined
    ? row.name
    : `${row.scope}:${row.scopeId}:${row.name}`;

/** The `{name, scope?, scopeId?}` a stored key shows as (the machine's has no scope fields). */
export function rowOfKey(key: string): {
  readonly name: SecretName;
  readonly scope?: SecretScope;
  readonly scopeId?: string;
} {
  const parsed = parseScopedKey(key);
  if (parsed === undefined || parsed.target.scope === 'machine') return { name: key };
  return { name: parsed.name, scope: parsed.target.scope, scopeId: parsed.target.id };
}

/** How a stored key reads in a sentence and a log: the name, and which project or ferret it is when it is not the machine's. */
export function secretLabel(key: string): string {
  const parsed = parseScopedKey(key);
  return parsed === undefined || parsed.target.scope === 'machine'
    ? key
    : `${parsed.name} (${parsed.target.scope} ${parsed.target.id})`;
}

/** `config/vault-limits/<NAME>.yaml`. Axis `configure`: a remote editor needs the secrets-configure grant. */
export const VaultLimitsFile = defineConfig({
  collection: 'vault-limits',
  name: /^(?:(?:project|ferret)\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.)?[A-Z][A-Z0-9_]{0,63}$/u,
  schema: SecretLimitsSchema,
  axis: 'configure',
  // The def's judge sees one file, and a file is named for its secret; the collection's name is not passed, so the
  // sentence names the file's own lists. The route says which secret.
  loosens: (before, after) => limitsLoosen('this secret', before, after),
});

// ─── deciding ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether `host` (as a URL spells it: lowercase, port when written) is one the limits allow. Empty = any. */
export const hostPermitted = (limits: SecretLimits, host: string): boolean =>
  limits.hosts.length === 0 || limits.hosts.includes(host.toLowerCase());

/** A program the daemon has PROVEN: the canonical absolute path of the file that will run. Never an argv string. */
export function programPermitted(limits: SecretLimits, provenPath: string): boolean {
  if (limits.programs.length === 0) return true;
  const base = provenPath.slice(provenPath.lastIndexOf('/') + 1);
  return limits.programs.some(listed => (listed.startsWith('/') ? listed === provenPath : listed === base));
}

/** The sentence for a host refusal: the secret, the host and the rule, never a value. */
export const hostRefusal = (key: string, host: string, limits: SecretLimits): string =>
  `${secretLabel(key)} may only be sent to ${limits.hosts.join(', ')}; ${host} is not one of them (the secret's host limit)`;

/** The sentence for a program refusal: the secret, the program and the rule, never a value. */
export const programRefusal = (key: string, program: string, limits: SecretLimits): string =>
  `${secretLabel(key)} may only be given to ${limits.programs.join(', ')}; ${program.slice(0, 120)} is not one of them (the secret's program limit)`;

/** The sentence when the limits cannot be read, or a program cannot be proven: the secret is refused, and why. */
export const limitsUnreadable = (key: string): string =>
  `${secretLabel(key)}'s limits file cannot be read, so ${secretLabel(key)} is refused until it is fixed (config/vault-limits/${limitsFileName(key)}.yaml)`;
export const programUnproven = (key: string, program: string): string =>
  `${secretLabel(key)} has a program limit and ${program.slice(0, 120)} could not be proven to be an installed, root-owned program, so it is refused (the secret's program limit)`;

// ─── suggesting ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Where well-known keys are used. A SUGGESTION: shown to the owner, never applied without them. */
const KNOWN_SITES: readonly (readonly [prefix: string, host: string])[] = [
  ['ANTHROPIC_', 'api.anthropic.com'],
  ['OPENAI_', 'api.openai.com'],
  ['GROQ_', 'api.groq.com'],
  ['GITHUB_', 'api.github.com'],
  ['GH_', 'api.github.com'],
  ['CLOUDFLARE_', 'api.cloudflare.com'],
];

/** The hosts a secret of this name is usually sent to, when the name says; otherwise none. */
export function suggestedHosts(name: string): readonly string[] {
  const known = KNOWN_SITES.find(([prefix]) => name.startsWith(prefix));
  return known === undefined ? [] : [known[1]];
}

// ─── wire ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `PUT /v1/secrets/:name/limits`: a list left out is left as it is; an empty list clears it to "any" (a widening). */
export const PutSecretLimitsBodySchema = z.strictObject({
  hosts: SecretLimitsSchema.shape.hosts.unwrap().optional(),
  programs: SecretLimitsSchema.shape.programs.unwrap().optional(),
});
export type PutSecretLimitsBody = z.infer<typeof PutSecretLimitsBodySchema>;

/** One secret's limits as the listing and the editor show them. */
export const SecretLimitsViewSchema = z.strictObject({
  name: SecretNameSchema,
  /** Where the secret applies; absent means the machine (the same fields a listing row carries). */
  scope: SecretScopeSchema.optional(),
  scopeId: ScopeIdSchema.optional(),
  hosts: z.array(z.string()).readonly(),
  programs: z.array(z.string()).readonly(),
  /** Hosts the name suggests, when none are set. Only ever offered to the owner. */
  suggestedHosts: z.array(z.string()).readonly(),
  /** Sentences, when a widening of these limits waits for the owner (the limits above are the tighter ones in effect). */
  held: z.array(z.string()).readonly().optional(),
  /** The limits file does not check and no earlier version stands: the secret is refused until it is fixed. */
  unreadable: z.literal(true).optional(),
});
export type SecretLimitsView = z.infer<typeof SecretLimitsViewSchema>;

/** What `PUT …/limits` answers: the limits now in effect, and whether a widening is waiting for the owner. */
export const SecretLimitsResultSchema = z.strictObject({
  name: SecretNameSchema,
  scope: SecretScopeSchema.optional(),
  scopeId: ScopeIdSchema.optional(),
  hosts: z.array(z.string()).readonly(),
  programs: z.array(z.string()).readonly(),
  /** Sentences naming what the owner must still confirm; empty when everything asked is in effect. */
  held: z.array(z.string()).readonly(),
});
export type SecretLimitsResult = z.infer<typeof SecretLimitsResultSchema>;
