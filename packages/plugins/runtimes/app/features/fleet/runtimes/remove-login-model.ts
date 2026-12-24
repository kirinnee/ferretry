/**
 * What removing a login that runtimes still use SAYS and SENDS — the pure half of `./remove-login-in-use.tsx`.
 *
 * The daemon does the move and the removal in ONE apply (`credential.remove` with `switchRuntimes`, `removeRuntimes`,
 * `defaultRuntime`) and refuses what cannot work. This module turns what the browser already holds into the choices on
 * screen and the one change they make; it decides nothing the daemon does not check again.
 */
import { keyRefused, type LoginView } from '@ferretry/plugin-logins/contract';
import type { AccountChange, MachineView, RuntimeView } from '../../../../contract/index.ts';

/** One runtime's choice: move it to another login, or remove it with this one. */
export type RuntimeChoice = { readonly kind: 'move'; readonly to: string } | { readonly kind: 'remove' };

/** A login a runtime could move to: same tool, switched on and ready. */
interface MoveTarget {
  readonly id: string;
  /** The login in the words the Logins page says it. */
  readonly name: string;
}

/** The choices, by the runtime's stable id: a name can be given to another runtime between the read and the press. */
export type Choices = ReadonlyMap<string, RuntimeChoice>;

/** The runtimes the person set up on this login (a runtime Ferretry made from it by itself goes with it, unasked). */
export const runtimesOnLogin = (login: LoginView, runtimes: readonly RuntimeView[]): readonly RuntimeView[] => {
  const made = new Set(login.usedByDerived ?? []);
  const names = new Set(login.usedBy.filter(name => !made.has(name)));
  return runtimes.filter(runtime => names.has(runtime.name));
};

/**
 * Two logins of the SAME KIND: both are sign-ins (store is not 'environment'), or both are keys made from the SAME preset. A key
 * without a preset is the same kind as nothing. A move across kinds can change a runtime's model (another company's list), so it is never offered.
 */
const sameKind = (from: LoginView, to: LoginView): boolean => {
  if (from.store !== 'environment' && to.store !== 'environment') return true;
  const [a, b] = [from.environment?.preset?.id, to.environment?.preset?.id];
  return from.store === 'environment' && to.store === 'environment' && a !== undefined && a === b;
};

/** Logins that drive the same tool as this runtime, of the same kind as the one going, switched on and READY. One that needs a sign-in, is being checked or is due a refresh is never offered. */
export const moveTargets = (
  runtime: RuntimeView,
  logins: readonly LoginView[],
  removing: string,
  said: (login: LoginView) => string,
): readonly MoveTarget[] => {
  const from = logins.find(login => login.id === removing);
  if (from === undefined) return [];
  return logins
    .filter(
      login =>
        login.id !== removing &&
        sameKind(from, login) &&
        login.disabled === undefined &&
        login.status.word === 'ready' &&
        !keyRefused(login) &&
        login.harnesses.includes(runtime.harness),
    )
    .map(login => ({ id: login.id, name: said(login) }));
};

/** Same-kind logins that read as ready but whose key the company refused: never offered, and named when nothing else is. */
export const refusedTargets = (
  runtime: RuntimeView,
  logins: readonly LoginView[],
  removing: string,
  said: (login: LoginView) => string,
): readonly string[] => {
  const from = logins.find(login => login.id === removing);
  if (from === undefined) return [];
  return logins
    .filter(
      login =>
        login.id !== removing &&
        sameKind(from, login) &&
        login.disabled === undefined &&
        keyRefused(login) &&
        login.harnesses.includes(runtime.harness),
    )
    .map(said);
};

/** Choices that still fit after a fresh read: the runtime is still on the login (same id), a move's target is still offered. */
export const stillFit = (
  rows: readonly RuntimeView[],
  logins: readonly LoginView[],
  removing: string,
  choices: Choices,
  said: (login: LoginView) => string,
): Choices =>
  new Map(
    rows.flatMap(row => {
      const choice = choices.get(row.id);
      if (choice === undefined) return [];
      if (choice.kind === 'move' && !moveTargets(row, logins, removing, said).some(target => target.id === choice.to))
        return [];
      return [[row.id, choice] as const];
    }),
  );

/** The runtimes the choices remove, by name. */
const removedBy = (rows: readonly RuntimeView[], choices: Choices): readonly string[] =>
  rows.filter(row => choices.get(row.id)?.kind === 'remove').map(row => row.name);

/** The machine's default runtime goes with the removal: another default is asked for. */
export const losesDefault = (
  machine: Pick<MachineView, 'defaultRuntime'> | null,
  rows: readonly RuntimeView[],
  choices: Choices,
): boolean => machine?.defaultRuntime != null && removedBy(rows, choices).includes(machine.defaultRuntime);

/** Runtimes that could become the new default: every one the removal leaves. */
export const defaultCandidates = (
  runtimes: readonly RuntimeView[],
  rows: readonly RuntimeView[],
  choices: Choices,
): readonly RuntimeView[] => runtimes.filter(runtime => !removedBy(rows, choices).includes(runtime.name));

/** Every runtime has a choice (when none is open, nothing is left to decide). */
export const allChosen = (rows: readonly RuntimeView[], choices: Choices): boolean =>
  rows.every(row => choices.get(row.id) !== undefined);

/** The one change the choices make. */
export const removalChange = (
  loginId: string,
  rows: readonly RuntimeView[],
  choices: Choices,
  defaultRuntime: string | undefined,
): AccountChange => {
  const switchRuntimes: Record<string, string> = {};
  const removeRuntimes: string[] = [];
  for (const row of rows) {
    const choice = choices.get(row.id);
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
