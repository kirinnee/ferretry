/**
 * Stray-login catcher (Limits case 16). One renewal attempt per ferret, login and sign-in, persisted before calling
 * Logins. Unknown health readings keep the last episode. Only an inbox-only tell port may carry an owed retry.
 * Production currently supplies none: Mailbox's passive live-lead path excludes login-ended/interactive recipients.
 * Renewed logins therefore stay on Why, without typing, asking the owner or touching credentials.
 */
import type { MachineMembersStore } from './machine-notices.ts';

export interface StrayTarget {
  readonly login: string;
  readonly signIn?: number;
}
export interface StraySignal extends StrayTarget {
  readonly ferret: string;
}
export type StrayWhy = 'login_waiting' | 'login_lapsed' | 'login_ended' | 'login_renewed';
export const STRAY_RETRY_MESSAGE = (login: string): string =>
  `Your login ${login} was renewed. Retry your last step once.`;

/** A timed-out attempt is final too: a late result must never reopen the episode or send a retry. */
const STRAY_RENEW_BOUND_MS = 10_000;
/** At capacity, refuse new attempts rather than evicting deduplication and reopening a live episode. */
const STRAY_MAX_EPISODES = 4096;
type StrayPhase = 'renewing' | 'owed' | 'done' | 'waiting' | 'ended' | 'lapsed';
export const strayStep = (phase: string | undefined): 'renew' | 'tell' | 'rest' =>
  phase === undefined ? 'renew' : phase === 'owed' ? 'tell' : 'rest';
export function strayPhaseOf(outcome: string): StrayPhase {
  if (outcome === 'renewed') return 'owed';
  if (outcome === 'needs_you') return 'waiting';
  if (outcome === 'ended') return 'ended';
  return 'lapsed';
}
export function strayWhy(phase: string | undefined): StrayWhy | undefined {
  if (phase === 'waiting') return 'login_waiting';
  if (phase === 'ended') return 'login_ended';
  if (phase === 'owed') return 'login_renewed';
  return phase === 'lapsed' || phase === 'renewing' ? 'login_lapsed' : undefined;
}
export interface StrayLoginPorts {
  allowed(): Promise<{ readonly enabled: boolean; readonly mayNudge: boolean }>;
  paused(): boolean;
  renewer(): ((login: string, reporter: string) => Promise<string>) | undefined;
  failing(): Promise<readonly StraySignal[]>;
  /** Authoritative inventories; absent means unknown, never removal. */
  known(): Promise<ReadonlySet<string> | undefined>;
  knownLogins(): Promise<ReadonlySet<string> | undefined>;
  /** Fresh live state, qualifying failure and login, including runtime fallback; absent means do nothing. */
  current(ferret: string): Promise<StrayTarget | undefined>;
  held(ferret: string): Promise<string | undefined>;
  /** MUST be inbox-only, with no path to harness delivery. Absent: leave the retry owed on Why. */
  tell?(ferret: string, message: string, sendId: string): Promise<void>;
  noted?(ferret: string, outcome: 'done' | 'failed'): Promise<void>;
  after(ms: number, action: () => void): () => void;
  readonly memory: MachineMembersStore;
  record(type: string, data: Readonly<Record<string, string>>): void;
}
type Rows = Map<string, string>;

/** Unknown readings never create or move an episode. Only a confirmed later sign-in can supersede one. */
function episodeKey(rows: Rows, signal: StraySignal & { readonly signIn: number }): string {
  const prefix = `${signal.ferret}|${signal.login}|`;
  const old = [...rows.keys()].find(key => key.startsWith(prefix));
  const key = `${prefix}${String(signal.signIn)}`;
  if (old !== undefined) {
    const counter = old.slice(prefix.length);
    if (Number(counter) >= signal.signIn) return old;
  }
  return key;
}
const sameEpisode = (target: StrayTarget, login: string, counter: string): boolean =>
  target.login === login && knownCounter(target.signIn) && String(target.signIn) === counter;
const knownCounter = (counter: number | undefined): counter is number =>
  counter !== undefined && Number.isSafeInteger(counter) && counter >= 0;

export class WardenStrayLogins {
  private whys: ReadonlyMap<string, StrayWhy> = new Map();
  constructor(private readonly ports: StrayLoginPorts) {}
  why(ferret: string): StrayWhy | undefined {
    return this.whys.get(ferret);
  }

  async look(): Promise<void> {
    const renew = this.ports.renewer();
    if (renew === undefined || !(await this.ports.allowed()).enabled) {
      this.whys = new Map();
      return;
    }
    if (this.ports.paused()) return;
    const signals = await this.ports.failing();
    const held = await this.ports.memory.read();
    const rows: Rows = new Map(Object.entries(held).map(([key, value]) => [key, value[0] ?? 'done']));
    await this.forgetGone(rows);
    await this.renewNew(rows, signals, renew);
    await this.tellOwed(rows);
    this.whys = new Map(
      signals.flatMap(signal => {
        const prefix = `${signal.ferret}|${signal.login}|`;
        const key = [...rows.keys()].find(key => key.startsWith(prefix));
        const why = strayWhy(key === undefined ? undefined : rows.get(key));
        return why === undefined ? [] : [[signal.ferret, why] as const];
      }),
    );
  }
  private async save(rows: Rows): Promise<void> {
    await this.ports.memory.write(Object.fromEntries([...rows].map(([key, phase]) => [key, [phase]])));
  }
  private async forgetGone(rows: Rows): Promise<void> {
    const known = await this.ports.known();
    const logins = await this.ports.knownLogins();
    const gone = [...rows.keys()].filter(key => {
      const [ferret = '', login = ''] = key.split('|');
      return (known !== undefined && !known.has(ferret)) || (logins !== undefined && !logins.has(login));
    });
    for (const key of gone) rows.delete(key);
    if (gone.length > 0) await this.save(rows);
  }
  /** Read enablement after the target lookup, and load last, so a gate change during that read prevents the effect. */
  private async target(ferret: string, nudge = false): Promise<StrayTarget | undefined> {
    const target = await this.ports.current(ferret).catch(() => undefined);
    const allowed = await this.ports.allowed().catch(() => undefined);
    return allowed?.enabled !== true || (nudge && !allowed.mayNudge) || this.ports.paused() !== false
      ? undefined
      : target;
  }
  /** A counter learned only after persistence must wait for a new, correctly keyed attempt. */
  private async ready(key: string, nudge = false): Promise<boolean> {
    const [ferret = '', login = '', counter = ''] = key.split('|');
    const target = await this.target(ferret, nudge);
    return target !== undefined && sameEpisode(target, login, counter);
  }
  /** One call-boundary gate. After its last read there is no await before invoking the renewer. */
  private async gatedRenew(
    renew: (login: string, reporter: string) => Promise<string>,
    key: string,
  ): Promise<string | undefined> {
    const [ferret = '', login = '', counter = ''] = key.split('|');
    const target = await this.ports.current(ferret).catch(() => undefined);
    const allowed = await this.ports.allowed().catch(() => undefined);
    if (
      target === undefined ||
      !sameEpisode(target, login, counter) ||
      allowed?.enabled !== true ||
      this.ports.paused() !== false
    )
      return undefined;
    let cancel: (() => void) | undefined;
    const late = new Promise<string>(resolve => {
      cancel = this.ports.after(STRAY_RENEW_BOUND_MS, () => resolve('timed_out'));
    });
    try {
      return await Promise.race([renew(login, ferret), late]);
    } catch {
      return 'failed';
    } finally {
      cancel?.();
    }
  }
  private async renewNew(
    rows: Rows,
    signals: readonly StraySignal[],
    renew: (login: string, reporter: string) => Promise<string>,
  ): Promise<void> {
    for (const signal of signals) {
      const target = await this.target(signal.ferret);
      if (
        target === undefined ||
        target.login !== signal.login ||
        !knownCounter(target.signIn) ||
        (signal.signIn !== undefined && signal.signIn !== target.signIn)
      )
        continue;
      // Inventory can lack a counter that the fresh lookup already knows. Persist the counter we will actually renew.
      const key = episodeKey(rows, { ...signal, signIn: target.signIn });
      const prefix = `${signal.ferret}|${signal.login}|`;
      const older = [...rows].filter(([old]) => old !== key && old.startsWith(prefix));
      if (
        strayStep(rows.get(key)) !== 'renew' ||
        rows.size >= STRAY_MAX_EPISODES ||
        !sameEpisode(target, signal.login, key.split('|')[2] ?? '')
      )
        continue;
      rows.set(key, 'renewing');
      await this.save(rows);
      // Keep earlier deduplication until a known episode passes the gate and actually makes its attempt.
      const outcome = await this.gatedRenew(renew, key);
      if (outcome === undefined) {
        rows.delete(key);
        await this.save(rows);
        continue;
      }
      for (const [old] of older) rows.delete(old);
      rows.set(key, strayPhaseOf(outcome));
      await this.save(rows);
      this.ports.record('warden.stray_login', { login: signal.login, ferret: signal.ferret, outcome });
    }
  }
  private async tellOwed(rows: Rows): Promise<void> {
    const tell = this.ports.tell;
    if (tell === undefined) return;
    for (const [key, phase] of [...rows]) {
      if (strayStep(phase) !== 'tell') continue;
      if (this.ports.paused()) continue;
      const [ferret = '', login = '', counter = ''] = key.split('|');
      const allowed = await this.ports.allowed();
      const target = await this.ports.current(ferret);
      if (!allowed.enabled || this.ports.paused()) continue;
      if (!allowed.mayNudge || target === undefined || !sameEpisode(target, login, counter)) {
        rows.set(key, 'done');
        await this.save(rows);
        continue;
      }
      if ((await this.ports.held(ferret)) !== undefined || this.ports.paused()) continue;
      // Written before acceptance: an uncertain receipt is never handed over twice.
      rows.set(key, 'done');
      await this.save(rows);
      if ((await this.ports.held(ferret)) !== undefined || !(await this.ready(key, true))) {
        rows.set(key, 'owed');
        await this.save(rows);
        continue;
      }
      const sent = await tell(ferret, STRAY_RETRY_MESSAGE(login), `warden-stray:${key}`)
        .then(() => true)
        .catch(() => false);
      await this.ports.noted?.(ferret, sent ? 'done' : 'failed');
    }
  }
}
