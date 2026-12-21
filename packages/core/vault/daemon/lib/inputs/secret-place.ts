import {
  MACHINE_TARGET,
  ScopeIdSchema,
  type SecretScope,
  type SecretTarget,
  UNFILED_PROJECT,
} from '../../../contract/index.ts';

/**
 * WHERE A SECURE COPY'S SECRET LANDS (docs/secure-copy.md › Where a copy can go): the scope the ferret ASKED for, turned
 * into the one scope the Vault will write. Pure: the project is a fact Ferrets owns and the caller hands in, never the
 * ferret's words, and `ferret` is the caller's OWN id, so a ferret can reach nothing but its own project and itself.
 *
 * - no scope asked: the ferret's project if it has one, else the machine;
 * - `project`: the ferret's project, or a sentence when it has none (an unfiled ferret has no project secrets);
 * - `ferret`: this ferret, ending with it unless the owner keeps it;
 * - `machine`: the whole machine.
 *
 * The sentences are fixed text: they reach the ferret and the log, so they quote nothing the ferret wrote.
 */
export type SecretPlace =
  | { readonly ok: true; readonly target: SecretTarget }
  | { readonly ok: false; readonly sentence: string };

export const NO_PROJECT_SENTENCE =
  'this ferret is not in a project, so there are no project secrets for it: ask for scope "ferret" or "machine"';
const NO_FERRET_SENTENCE = 'this ferret has no id a secret can be filed under: ask for scope "machine"';

export function placeSecret(ferret: string, asked: SecretScope | undefined, project: string | undefined): SecretPlace {
  const parsedProject = ScopeIdSchema.safeParse(project);
  const projectId = parsedProject.success && parsedProject.data !== UNFILED_PROJECT ? parsedProject.data : undefined;
  if (asked === 'machine') return { ok: true, target: MACHINE_TARGET };
  if (asked === 'ferret') {
    const own = ScopeIdSchema.safeParse(ferret);
    return own.success
      ? { ok: true, target: { scope: 'ferret', id: own.data } }
      : { ok: false, sentence: NO_FERRET_SENTENCE };
  }
  if (projectId !== undefined) return { ok: true, target: { scope: 'project', id: projectId } };
  return asked === 'project' ? { ok: false, sentence: NO_PROJECT_SENTENCE } : { ok: true, target: MACHINE_TARGET };
}
