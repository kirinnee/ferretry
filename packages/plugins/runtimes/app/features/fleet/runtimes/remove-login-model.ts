/**
 * What removing a login that runtimes still use SAYS and SENDS — the pure half of `./remove-login-in-use.tsx`.
 *
 * The daemon does the move and the removal in ONE apply (`credential.remove` with `switchRuntimes`, `removeRuntimes`,
 * `defaultRuntime`) and refuses what cannot work. This module turns what the browser already holds into the choices on
 * screen and the one change they make; it decides nothing the daemon does not check again.
 */
import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { AccountChange, MachineView, RuntimeView } from '../../../../contract/index.ts';

/** One runtime's choice: move it to another login, or remove it with this one. */
export type RuntimeChoice = { readonly kind: 'move'; readonly to: string } | { readonly kind: 'remove' };

/** A login a runtime could move to. */
interface MoveTarget {
  readonly id: string;
  /** The login in the words the Logins page says it. */
  readonly name: string;
  /** It must be signed in before the moved runtime can start: marked, never hidden. */
  readonly needsSignIn: boolean;
  readonly ready: boolean;
}

/** The runtimes the person set up on this login (a runtime Ferretry made from it by itself goes with it, unasked). */
export const runtimesOnLogin = (login: LoginView, runtimes: readonly RuntimeView[]): readonly RuntimeView[] => {
  const made = new Set(login.usedByDerived ?? []);
  const names = new Set(login.usedBy.filter(name => !made.has(name)));
  return runtimes.filter(runtime => names.has(runtime.name));
};

/** Logins that drive the same tool as this runtime, switched on, other than the one going. */
export const moveTargets = (
  runtime: RuntimeView,
  logins: readonly LoginView[],
  removing: string,
  said: (login: LoginView) => string,
): readonly MoveTarget[] =>
  logins
    .filter(login => login.id !== removing && login.disabled === undefined && login.harnesses.includes(runtime.harness))
    .map(login => ({
      id: login.id,
      name: said(login),
      needsSignIn: login.status.word === 'needs_sign_in',
      ready: login.status.word === 'ready',
    }));

/** The first ready login; with none ready, nothing is chosen and the person must pick. */
export const firstChoice = (targets: readonly MoveTarget[]): RuntimeChoice | undefined => {
  const first = targets.find(target => target.ready);
  return first === undefined ? undefined : { kind: 'move', to: first.id };
};

/** The runtimes the choices remove. */
const removedBy = (choices: ReadonlyMap<string, RuntimeChoice | undefined>): readonly string[] =>
  [...choices].flatMap(([name, choice]) => (choice?.kind === 'remove' ? [name] : []));

/** The machine's default runtime goes with the removal: another default is asked for. */
export const losesDefault = (
  machine: Pick<MachineView, 'defaultRuntime'> | null,
  choices: ReadonlyMap<string, RuntimeChoice | undefined>,
): boolean => machine?.defaultRuntime != null && removedBy(choices).includes(machine.defaultRuntime);

/** Runtimes that could become the new default: every one the removal leaves. */
export const defaultCandidates = (
  runtimes: readonly RuntimeView[],
  choices: ReadonlyMap<string, RuntimeChoice | undefined>,
): readonly RuntimeView[] => runtimes.filter(runtime => !removedBy(choices).includes(runtime.name));

/** Every runtime has a choice (when none is open, nothing is left to decide). */
export const allChosen = (
  rows: readonly RuntimeView[],
  choices: ReadonlyMap<string, RuntimeChoice | undefined>,
): boolean => rows.every(row => choices.get(row.name) !== undefined);

/** The one change the choices make. */
export const removalChange = (
  loginId: string,
  rows: readonly RuntimeView[],
  choices: ReadonlyMap<string, RuntimeChoice | undefined>,
  defaultRuntime: string | undefined,
): AccountChange => {
  const switchRuntimes: Record<string, string> = {};
  const removeRuntimes: string[] = [];
  for (const row of rows) {
    const choice = choices.get(row.name);
    if (choice?.kind === 'move') switchRuntimes[row.name] = choice.to;
    else if (choice?.kind === 'remove') removeRuntimes.push(row.name);
  }
  return {
    kind: 'credential.remove',
    id: loginId,
    ...(Object.keys(switchRuntimes).length === 0 ? {} : { switchRuntimes }),
    ...(removeRuntimes.length === 0 ? {} : { removeRuntimes }),
    ...(defaultRuntime === undefined ? {} : { defaultRuntime }),
  };
};
