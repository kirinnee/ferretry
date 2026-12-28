/**
 * Runtimes' answer to Ferrets' `runtime.start`: which harness and login a launch spends, and whether that login may be
 * spent now.
 *
 * A runtime is one login plus one profile (R2), so a ferret started on `rt` spends `rt`'s login. `resolve` is the same
 * `api.resolve` the auto-resume question uses, so a runtime that cannot serve a launch now (unknown, switched off, login
 * missing or needing sign-in, profile missing) is refused with one plain sentence naming it and the way forward, never
 * launched signed out.
 *
 * `login` is the ONE check of whether a login may be spent: switched off, or over its spend budget, is a plain sentence
 * naming the login and why. A runtime's login passes through it too, so a login is refused the same way whether it was
 * named directly (`--login`) or reached through a runtime, and on every path that launches (start, resume, a move's target).
 *
 * Pure apart from the seams it is handed.
 */
import type {
  LoginStartResolution,
  RuntimeModelCatalog,
  RuntimeStartResolution,
  RuntimeStartSource,
} from '@ferretry/core-ferrets/contract';
import { budgetResetWords, type LoginView, type LoginsApi } from '@ferretry/plugin-logins/contract';
import { RuntimeIdSchema, type RuntimesApi } from '../../../contract/index.ts';
import { runtimeModelCatalog } from '../runtime-model-catalog.ts';

export interface RuntimeStartAnswerDeps {
  readonly resolve: RuntimesApi['resolve'];
  /** Whether a file under this runtime's name waits for the owner's yes. Absent: none does. */
  readonly waiting?: (runtime: string) => boolean;
  /** The machine's default runtime; absent: the answer names none. */
  readonly default?: RuntimesApi['default'];
  readonly logins: Pick<LoginsApi, 'list'> & Partial<Pick<LoginsApi, 'launchRefusal'>>;
  /**
   * How Usage words the hold on a login its budget holds ("over its daily budget on this machine (its $10.00 hard limit) until
   * Wed 4:00 PM PST"), the end in the zone the owner's device last reported. Absent, or `undefined` for a login: the sentence is
   * worded here from the login's own budget view, the end in the budget's zone with the zone named.
   */
  readonly heldPhrase?: (login: string) => string | undefined;
  /**
   * The published runtimes (`RuntimesApi.catalog`), read for what a runtime serves. Absent: the answer has no `catalog`
   * member, which a move onto another runtime reads as "not built yet".
   */
  readonly catalog?: RuntimesApi['catalog'];
  /**
   * Why an AUTO launch of the runtime NAMED is refused while every other mode is not (the published account's
   * `autoRefusal`); `undefined` verifies no refusal. A failed lookup rejects and refuses AUTO only.
   */
  readonly autoRefusal?: (runtime: string, harness: string) => Promise<string | undefined>;
}

/** Said after why a runtime cannot start: the way out may be the owner's answer. */
export const WAITS = 'A change to this runtime waits for your yes under Needs you.';
const REMEDY = 'run `fy runtimes` to see what can start, or fix it in Settings';

/** Why `login` cannot be spent now, in one sentence; `undefined` when it can. */
function whyNot(login: LoginView, heldPhrase: RuntimeStartAnswerDeps['heldPhrase']): string | undefined {
  if (login.disabled !== undefined) {
    const { reason, until } = login.disabled;
    return `login ${login.id} is switched off${reason === undefined ? '' : ` (${reason})`}${until === undefined ? '' : ` until ${until}`}`;
  }
  const held = [login.budget?.daily, login.budget?.weekly].flatMap((period, index) =>
    period === undefined || period.level === 'ok'
      ? []
      : [{ period, name: (index === 0 ? 'daily' : 'weekly') as 'daily' | 'weekly' }],
  );
  const worst = held.find(entry => entry.period.level === 'over_hard') ?? held[0];
  if (worst === undefined) return undefined;
  const { period, name } = worst;
  const phrase = heldPhrase?.(login.id);
  if (phrase !== undefined && phrase !== '') return `login ${login.id} is ${phrase}`;
  const hard = period.level === 'over_hard';
  const limit = hard ? period.hard : period.trigger;
  return `login ${login.id} is over its ${name} budget on this machine${limit === undefined ? '' : ` (its $${limit.toFixed(2)} ${hard ? 'hard limit' : 'trigger'})`} until ${budgetResetWords(Date.parse(period.resetsAt), (login.budget as NonNullable<LoginView['budget']>).timeZone, name)}`;
}

export function runtimeStartAnswer(deps: RuntimeStartAnswerDeps): RuntimeStartSource {
  const login = async (name: string, harness?: string): Promise<LoginStartResolution> => {
    const refusal = harness === undefined ? undefined : await deps.logins.launchRefusal?.(name, harness);
    if (refusal !== undefined) return { ok: false, sentence: refusal };
    const listed = await deps.logins.list().catch(() => undefined);
    if (listed === undefined)
      return { ok: false, sentence: `login ${name} could not be checked, so the ferret was not started` };
    const found = listed.logins.find(entry => entry.id === name);
    if (found === undefined) return { ok: false, sentence: `login ${name} does not exist on this machine` };
    const reason = whyNot(found, deps.heldPhrase);
    return reason === undefined ? { ok: true } : { ok: false, sentence: reason };
  };
  const resolve = async (
    runtime: string,
    harness?: string,
    mode?: 'auto' | 'interactive',
  ): Promise<RuntimeStartResolution> => {
    const id = RuntimeIdSchema.safeParse(runtime);
    if (!id.success) return { ok: false, sentence: `${JSON.stringify(runtime)} is not a runtime name; ${REMEDY}` };
    const waiting = deps.waiting?.(id.data) === true;
    const notStarted = (why: string): RuntimeStartResolution => ({
      ok: false,
      sentence: `runtime ${id.data} was not started: ${why}; ${REMEDY}${waiting ? `. ${WAITS}` : ''}`,
    });
    const resolved = await deps.resolve(id.data, harness);
    if (!resolved.ok) return notStarted(resolved.sentence);
    const spendable = await login(resolved.runtime.login, resolved.runtime.harness);
    if (!spendable.ok) return notStarted(spendable.sentence);
    // Admission is per launch mode: a refusal that stops only an auto ferret never stops the others.
    let autoRefusal: string | undefined;
    try {
      autoRefusal =
        mode === 'auto' ? await deps.autoRefusal?.(resolved.runtime.id, resolved.runtime.harness) : undefined;
    } catch {
      return {
        ok: false,
        sentence: `runtime ${id.data} was not started: its auto launch could not be checked; ${REMEDY}`,
      };
    }
    if (autoRefusal !== undefined)
      return { ok: false, sentence: `runtime ${id.data} cannot start an auto ferret: ${autoRefusal}; ${REMEDY}` };
    return {
      ok: true,
      harness: resolved.runtime.harness,
      login: resolved.runtime.login,
      ...(resolved.derived === true ? { derived: true as const } : {}),
      ...(resolved.derived === true && waiting ? { waiting: true as const } : {}),
    };
  };
  // A failed lookup REJECTS: Ferrets turns that into its plain refusal. Answering `undefined` here would read as "the
  // machine has no default" and start the ferret on a fallback harness, which is exactly what a default forbids.
  const defaultRuntime = async (): Promise<string | undefined> => await deps.default?.();
  const catalogDep = deps.catalog;
  if (catalogDep === undefined) return { login, resolve, defaultRuntime };
  // What the runtime NAMED serves, by name or by id, from the one published view; `undefined` when it is not published or
  // the publication cannot be read (the contract's "cannot say"). Read-only and values-free (`runtimeModelCatalog`).
  const catalog = async (runtime: string): Promise<RuntimeModelCatalog | undefined> => {
    const published = await catalogDep().catch(() => undefined);
    const view = published?.find(entry => entry.name === runtime || entry.id === runtime);
    return view === undefined ? undefined : runtimeModelCatalog(view);
  };
  return { login, resolve, defaultRuntime, catalog };
}
