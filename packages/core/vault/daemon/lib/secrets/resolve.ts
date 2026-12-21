/**
 * THE ONE PLACE a secret NAME becomes a value for a caller (docs/secrets.md › Scopes).
 *
 * Every lookup by name goes through {@link resolveSecret}: a use child's environment, the `${secret:NAME}` expansion of
 * a ferret's launch environment, the kernel's own-secret resolver and the outbound send. The narrower scope wins
 * (ferret, then project, then machine), and a caller reaches ONLY its own scopes:
 *
 * - a ferret reaches `ferret:<its id>:NAME` and the secrets of ITS project, never another ferret's or another project's;
 * - a caller outside any project (no ferret, an unfiled one, a project the Ferrets record does not name) reaches the
 *   machine's only: an unknown project falls back to the machine, never to a neighbour's.
 *
 * The caller's PROJECT is never taken from the caller's own words: {@link callerOf} asks Ferrets, which owns the ferret's
 * record and stamped the project when the ferret started. Nothing here opens a vault: it reads a map the vault's own
 * holders already opened, and it returns the value to the one place that puts it in a child.
 */

import {
  type SecretScope,
  type SecretTarget,
  ScopeIdSchema,
  scopedKey,
  UNFILED_PROJECT,
} from '../../../contract/index.ts';

/** Who is asking: a ferret (its id) and the project the ferret was started in. Both absent is the machine itself. */
export interface SecretCaller {
  readonly ferret?: string;
  readonly project?: string;
}

/** What a name resolved to, and from which scope; or why nothing did. The value stays inside the Vault's holders. */
export type Resolution =
  | {
      readonly kind: 'resolved';
      readonly scope: SecretScope;
      /** The stored key of the secret that won (the plain name for the machine): what its own limits are filed under. */
      readonly key: string;
      readonly value: string;
    }
  | { readonly kind: 'refused' };

/** What the policy functions look a name up in: a plain map, or {@link lookupFor}'s caller-scoped view of one. */
export interface SecretLookup {
  get(name: string): string | undefined;
  has(name: string): boolean;
}

/** The scopes this caller reaches, narrowest first. A malformed id reaches nothing: it is dropped, not repaired. */
function reach(caller: SecretCaller): readonly SecretTarget[] {
  const ferret = ScopeIdSchema.safeParse(caller.ferret);
  const project = ScopeIdSchema.safeParse(caller.project);
  return [
    ...(ferret.success ? [{ scope: 'ferret', id: ferret.data } as const] : []),
    ...(project.success && project.data !== UNFILED_PROJECT ? [{ scope: 'project', id: project.data } as const] : []),
    { scope: 'machine' },
  ];
}

/**
 * Whether `caller` reaches the scope a row or key sits in: the machine's always, a project's or a ferret's only when it is one
 * of the caller's own ({@link reach}, the very list {@link resolveSecret} walks). The listing, its notes and limits use THIS, so
 * a ferret with no project, an unfiled one or a project Ferrets could not name reaches there exactly what a lookup does.
 */
export function reachesScope(caller: SecretCaller, scope: SecretScope | undefined, id: string | undefined): boolean {
  return (
    scope === undefined ||
    reach(caller).some(target => target.scope === scope && (!('id' in target) || target.id === id))
  );
}

/**
 * Whether `name` is a plain (machine-spelled) name. A scoped key (`project:<id>:NAME`) is never a name: it has a colon, which
 * no secret name has. The ONE check every by-name door shares, so a stored key cannot be passed as a name.
 */
export const isPlainName = (name: string): boolean => !name.includes(':');

/**
 * `name` for `caller`: the narrowest scope that holds it, or refused. `values` is keyed by scoped key.
 *
 * A NAME NEVER CONTAINS A COLON. A caller that passed `project:<id>:NAME` as the name would otherwise hit that key as a
 * machine lookup and read another project's secret; such a name is refused, whatever the store holds.
 */
export function resolveSecret(name: string, caller: SecretCaller, values: ReadonlyMap<string, string>): Resolution {
  if (!isPlainName(name)) return { kind: 'refused' };
  for (const target of reach(caller)) {
    const value = values.get(scopedKey(target, name));
    if (value !== undefined) return { kind: 'resolved', scope: target.scope, key: scopedKey(target, name), value };
  }
  return { kind: 'refused' };
}

/**
 * The caller's view of a vault read: every `get` and `has` is {@link resolveSecret}. `noted` hears each name that
 * resolved from a scope narrower than the machine (the security log records it by name and scope, never a value).
 */
export function lookupFor(
  values: ReadonlyMap<string, string>,
  caller: SecretCaller,
  noted: (name: string, scope: SecretScope) => void = () => undefined,
): SecretLookup {
  const found = (name: string): string | undefined => {
    const resolution = resolveSecret(name, caller, values);
    if (resolution.kind === 'refused') return undefined;
    if (resolution.scope !== 'machine') noted(name, resolution.scope);
    return resolution.value;
  };
  return { get: found, has: name => resolveSecret(name, caller, values).kind === 'resolved' };
}

/** The caller for `ferret`: its project asked of Ferrets and nothing else. Failing to ask is none, never a guess. */
export async function callerOf(
  ferret: string | undefined,
  projectOf: (ferret: string) => Promise<string | undefined>,
): Promise<SecretCaller> {
  if (ferret === undefined) return {};
  try {
    const project = await projectOf(ferret);
    return project === undefined ? { ferret } : { ferret, project };
  } catch {
    return { ferret };
  }
}
