import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * Where a secret applies (docs/secrets.md › Scopes): the whole MACHINE, one PROJECT, or one FERRET. The same name in
 * two scopes resolves to the narrower one (ferret, then project, then machine).
 *
 * ONE STORE. A project's or a ferret's value rests in the same sealed document as a machine one, under a SCOPED KEY
 * (`project:<id>:NAME`, `ferret:<id>:NAME`). A machine name is `^[A-Z][A-Z0-9_]*$`, so a scoped key can never be
 * mistaken for one, and only the owner's routes ever write one.
 */
export const SECRET_SCOPES = ['machine', 'project', 'ferret'] as const;
export const SecretScopeSchema = z.enum(SECRET_SCOPES);
export type SecretScope = z.infer<typeof SecretScopeSchema>;

/** A project's or a ferret's id as a key part: no colon, so a key has exactly three parts. (A colon, unlike a slash, rides in a URL path segment.) */
export const ScopeIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u, 'not a project or ferret id');

/** Which scope a write or a removal names. Absent means the machine. */
export const SecretTargetSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('machine') }),
  z.strictObject({ scope: z.literal('project'), id: ScopeIdSchema }),
  z.strictObject({ scope: z.literal('ferret'), id: ScopeIdSchema }),
]);
export type SecretTarget = z.infer<typeof SecretTargetSchema>;

/** Ferrets' own spelling for work outside any project: it has no project secrets, so it resolves machine only. */
export const UNFILED_PROJECT = 'unfiled';

export const MACHINE_TARGET: SecretTarget = { scope: 'machine' };

/** The key a value rests under: the plain name for the machine, `<scope>:<id>:<name>` for the others. */
export function scopedKey(target: SecretTarget, name: string): string {
  return target.scope === 'machine' ? name : `${target.scope}:${target.id}:${name}`;
}

/** Splits a stored key into its scope and plain name; `undefined` for a key no writer of this store makes. */
export function parseScopedKey(key: string): { readonly target: SecretTarget; readonly name: string } | undefined {
  const parts = key.split(':');
  if (parts.length === 1) return { target: MACHINE_TARGET, name: key };
  const [scope, id, name, ...rest] = parts;
  if (rest.length > 0 || name === undefined || (scope !== 'project' && scope !== 'ferret')) return undefined;
  const target = SecretTargetSchema.safeParse({ scope, id });
  return target.success ? { target: target.data, name } : undefined;
}

/**
 * The project a ferret belongs to, asked of Ferrets, which owns the ferret's record. The project is stamped when the
 * ferret STARTS (from who started it; its helpers inherit it), so this is one read of that fact and never worked out
 * again from a folder. `undefined` for a ferret it does not know or one outside any project; absent or throwing, the
 * answer is none: the caller then resolves machine secrets only.
 */
export interface FerretProjects {
  projectOf(ferret: string): Promise<string | undefined>;
}

export const SecretScopes = defineHook('secrets.ferret-projects', {
  mode: 'provide',
  key: z.literal('ferrets'),
  value: z.custom<FerretProjects>(),
  takers: ['ferrets'],
});
