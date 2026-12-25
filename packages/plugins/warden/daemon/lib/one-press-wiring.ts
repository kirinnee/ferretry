/**
 * The one-press save wired to the daemon: Logins' marks through its reviewed-change port, the plan through Warden's own small
 * state file. Everything optional is read live, so a Logins that is off makes a save that names logins refuse, never half-write.
 */
import type { KernelPorts, StatePort } from '@ferretry/kernel/contract';
import { WARDEN_ONE_PRESS } from '../../contract/state.ts';
import type { OnePressPlanFile, OnePressReport, WardenAutoMoveLogins } from '../../contract/one-press.ts';
import type { LoginChangesStandIn, LoginFactsApi } from '../../contract/others.ts';
import {
  effectOf,
  onePressSave,
  type OnePressDeps,
  type OnePressEffect,
  type OnePressPlanStore,
  OnePressRefused,
  reportOf,
} from './one-press.ts';

/** The state-backed plan: its own file, damaged = no report (the file's `narrower`). */
function statePlanStore(state: StatePort): OnePressPlanStore {
  return {
    read: async () => {
      const read = await state.read(WARDEN_ONE_PRESS);
      return read.ok ? (read.value as OnePressPlanFile | undefined) : undefined;
    },
    write: async plan => {
      const written = await state.update(WARDEN_ONE_PRESS, () => plan);
      if (!written.ok) throw new Error(written.error.sentence);
    },
  };
}

export interface WardenOnePress {
  /** Whether Logins is on: without it a save that names logins is refused. */
  available(): boolean;
  effectOf(marks: WardenAutoMoveLogins): Promise<OnePressEffect>;
  run(
    effect: OnePressEffect,
    settings: (() => Promise<readonly string[]>) | undefined,
  ): Promise<{ readonly report: OnePressReport; readonly held: readonly string[] }>;
  /** The last save, when it did not finish (a file `running`, `waiting` or `failed`). */
  unfinished(): Promise<OnePressReport | undefined>;
}

/** What the daemon's build context gives: the kernel's state and clock, and the optional uses. */
export interface OnePressContext {
  readonly kernel: Pick<KernelPorts, 'state' | 'clock'>;
  readonly uses: {
    readonly logins: { current(): LoginFactsApi | undefined };
    readonly loginChanges: { current(): LoginChangesStandIn | undefined };
  };
}

/** Settings and login marks as one act; Logins and its change port are optional uses, read live. */
export function createOnePress(kernel: OnePressContext['kernel'], uses: OnePressContext['uses']): WardenOnePress {
  const options = {
    logins: () => uses.logins.current(),
    changes: () => uses.loginChanges.current(),
    nowIso: () => new Date(kernel.clock.nowMs()).toISOString(),
  };
  const plans = statePlanStore(kernel.state);
  const need = (): { logins: LoginFactsApi; changes: LoginChangesStandIn } => {
    const logins = options.logins();
    const changes = options.changes();
    if (logins === undefined || changes === undefined)
      throw new OnePressRefused(
        'login_change_refused',
        'logins are not available here, so no login can be marked; nothing was saved',
      );
    return { logins, changes };
  };
  const marks: OnePressDeps['marks'] = async () => {
    const { logins } = need();
    const rows = (await logins.list()).logins as readonly { id?: unknown; allowAutoMove?: unknown }[];
    return new Map(
      rows.flatMap(row => (typeof row.id === 'string' ? [[row.id, row.allowAutoMove === true] as const] : [])),
    );
  };
  const deps = (settings: (() => Promise<readonly string[]>) | undefined): OnePressDeps => ({
    marks,
    setMark: async (id, allowed) => {
      const { changes } = need();
      // Staged and applied one login at a time: Logins' staged change is bound to the files as they were, so the next one is derived after this one landed.
      const staged = await changes.stage({ kind: 'login.auto-move', id, allowed });
      const outcome = await changes.apply(staged.id);
      return { held: outcome.outcome === 'held' ? (outcome.sentences ?? []) : [] };
    },
    saveSettings: async () => ({ held: (await settings?.()) ?? [] }),
    plans,
    now: options.nowIso,
  });
  return {
    available: () => options.logins() !== undefined && options.changes() !== undefined,
    effectOf: async wanted => await effectOf({ marks }, wanted),
    run: async (effect, settings) => await onePressSave(deps(settings), effect, settings !== undefined),
    unfinished: async () => {
      const plan = await plans.read().catch(() => undefined);
      const report = plan === undefined ? undefined : reportOf(plan);
      return report?.unfinished === true ? report : undefined;
    },
  };
}
