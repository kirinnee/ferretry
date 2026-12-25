/**
 * DRIVEN KEYS: what the Warden proves and records before it presses ONE key in a ferret the owner drives
 * (`interactive-gate.ts`, the table; owner decision 24 Dec 2026, dominik's conditions 3 and 5).
 *
 * ═══ THE FOUR THINGS A KEY IN A DRIVEN FERRET NEEDS ═══
 *
 *   1. its check is a `runs` row (the caller asks {@link drivenMayRun}; an autonomous ferret is never asked here);
 *   2. the screen proof reads `idle` right before the key ({@link DrivenKeys.gate}): held and typing wait and say NOTHING,
 *      an unreadable screen presses nothing and is said ONCE per episode;
 *   3. ONE key per message, durably: a token is written BEFORE the key and settled after it ({@link DrivenKeys.claim}), so
 *      a daemon that dies between the token and the key never presses again, and a flapping screen never presses twice;
 *   4. one Activity line per key, with its reason ({@link DrivenKeys.noted}).
 *
 * A key the send path REFUSED was proved not pressed (the ferret was mid-turn at that moment), so it is not "the one key": its
 * token is dropped and the message may be tried again, at most {@link MAX_REFUSED} times, then it is given up and said once
 * ({@link DrivenKeys.refused}). Submitted, holding and a rejection may have been pressed, so they stay for ever.
 *
 * A Warden message that waits behind words in a person's box is never pressed over; after {@link WAIT_LINE_MS} of the box never
 * reading idle it gets ONE calm Activity line, at most ({@link DrivenKeys.waited}).
 *
 * There is NO line in the ferret's own chat yet: that is its own piece, for everything the Warden types.
 */
import type { MachineMembersStore } from './machine-notices.ts';
import { type ScreenState, stateAllows } from './interactive-gate.ts';

/** What a key's Activity line says. `reason` is why it was pressed, in words the owner can read. */
export interface DrivenKeyNote {
  readonly sessionId: string;
  readonly outcome: 'done' | 'held' | 'failed';
  readonly detail: string;
  readonly reason: string;
}

/** Everything a driven ferret's key needs from the daemon: the screen proof, a durable memory, the Activity line. */
export interface DrivenAssist {
  /** What can be proved of the ferret's screen right now (`screen-state.ts`). */
  screen(sessionId: string): Promise<ScreenState>;
  /** Per ferret, the tokens this module keeps (`warden:driven-keys` in the Warden's state file). */
  readonly memory: MachineMembersStore;
  /** One Warden Activity line (a journal record and a Warden action). */
  note(note: DrivenKeyNote): void;
  /** One journal record. */
  record(type: string, data: Readonly<Record<string, string>>): void;
  /** The clock (ms), for the one calm line of a long wait. Left out: no such line. */
  readonly nowMs?: () => number;
}

/** What the gate says about one key. */
export type DrivenGate = 'go' | 'wait' | 'unreadable';

/** How many tokens one ferret keeps: the oldest go first. */
const KEPT_TOKENS = 20;

/** How many times a message whose key the send path refused is tried again before it is given up. */
const MAX_REFUSED = 3;

/** How long a message waits behind a box that never reads idle before it is said, once. */
const WAIT_LINE_MS = 30 * 60_000;

const keyToken = (messageKey: string): string => `key:${messageKey}=`;
const triesToken = (messageKey: string): string => `tries:${messageKey}=`;
const boxWaitToken = (episode: string): string => `wait:${episode}=`;
const boxWaitSaid = (episode: string): string => `waitsaid:${episode}`;

/**
 * ONE queue for every read-change-write of the token lists. The moves, the input check and the queue check each hold their own
 * `DrivenKeys` over the same stored lists and can run at the same moment: a write from a stale read would lose a `pending`
 * token, and a lost `pending` is a second Enter. (Module-level on purpose: the three instances share it.)
 */
let writing: Promise<unknown> = Promise.resolve();
const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
  const run = writing.then(work, work);
  writing = run.catch(() => undefined);
  return run;
};

/** The newest {@link KEPT_TOKENS}, the `key:` tokens last to go: a `said` or `wait` token never pushes a key out. */
const kept = (tokens: readonly string[]): readonly string[] => {
  let extra = tokens.length - KEPT_TOKENS;
  if (extra <= 0) return tokens;
  const left = [...tokens];
  for (let index = 0; index < left.length && extra > 0; ) {
    if (left[index]?.startsWith('key:') === true) index += 1;
    else {
      left.splice(index, 1);
      extra -= 1;
    }
  }
  return left.slice(-KEPT_TOKENS);
};

export class DrivenKeys {
  constructor(
    private readonly assist: () => DrivenAssist | undefined,
    private readonly modeOf: (sessionId: string) => Promise<'auto' | 'interactive' | undefined>,
    /** Whether a ferret is still in the fleet (`false`: gone, its tokens are dropped). Left out, or unreadable: kept. */
    private readonly alive?: (sessionId: string) => Promise<boolean | undefined>,
  ) {}

  /**
   * Whether a ferret is the owner's. A mode that cannot be read is the owner's: the gate only ever takes a key away, so
   * the safe reading of "cannot tell" is "driven".
   */
  async isDriven(sessionId: string): Promise<boolean> {
    return (await this.modeOf(sessionId).catch(() => 'interactive' as const)) !== 'auto';
  }

  /**
   * The screen proof before one key of one check, for one episode (a send, a message). `go` only when the proof reads `idle`
   * NOW. An unreadable screen is said once per episode; with no proof wired at all nothing is pressed.
   */
  async gate(check: string, sessionId: string, episode: string): Promise<DrivenGate> {
    const assist = this.assist();
    if (assist === undefined) return 'wait';
    const verdict = stateAllows(await assist.screen(sessionId).catch((): ScreenState => 'unknown'));
    if (verdict === 'press') return 'go';
    if (verdict === 'wait') return 'wait';
    const said = `said:${check}:${episode}`;
    const first = await this.change(assist, sessionId, held =>
      held.includes(said) ? { tokens: held, result: false } : { tokens: [...held, said], result: true },
    );
    if (first) assist.record('fleet.warden_driven_unreadable', { sessionId, check, episode });
    return 'unreadable';
  }

  /** The outcome already recorded for a message's key, when one was claimed before (the caller then presses nothing). */
  async prior(sessionId: string, messageKey: string): Promise<string | undefined> {
    const assist = this.assist();
    if (assist === undefined) return 'refused';
    const held = await this.tokens(assist, sessionId);
    return held.find(token => token.startsWith(keyToken(messageKey)))?.slice(keyToken(messageKey).length);
  }

  /** The ONE key a message gets: writes a `pending` token FIRST, so the caller may press once and a restart never presses again. */
  async claim(sessionId: string, messageKey: string): Promise<void> {
    const assist = this.assist();
    if (assist === undefined) return;
    await this.change(assist, sessionId, held => ({
      tokens: [...held, `${keyToken(messageKey)}pending`],
      result: undefined,
    }));
  }

  /** The outcome of the key a claim allowed. */
  async settle(sessionId: string, messageKey: string, outcome: string): Promise<void> {
    const assist = this.assist();
    if (assist === undefined) return;
    await this.change(assist, sessionId, held => ({
      tokens: held.map(token => (token.startsWith(keyToken(messageKey)) ? `${keyToken(messageKey)}${outcome}` : token)),
      result: undefined,
    }));
  }

  /**
   * The send path REFUSED the key (proved not pressed): drops the message's token so it may be tried again. After
   * {@link MAX_REFUSED} refusals it is given up for good (the token is put back as `refused`) and `gave-up` is answered once.
   */
  async refused(sessionId: string, messageKey: string): Promise<'again' | 'gave-up'> {
    const assist = this.assist();
    if (assist === undefined) return 'gave-up';
    const verdict = await this.change(assist, sessionId, held => {
      const earlier = Number(
        held.find(token => token.startsWith(triesToken(messageKey)))?.slice(triesToken(messageKey).length),
      );
      const tries = (Number.isFinite(earlier) ? earlier : 0) + 1;
      const rest = held.filter(
        token => !token.startsWith(keyToken(messageKey)) && !token.startsWith(triesToken(messageKey)),
      );
      return tries < MAX_REFUSED
        ? { tokens: [...rest, `${triesToken(messageKey)}${tries}`], result: 'again' as const }
        : { tokens: [...rest, `${keyToken(messageKey)}refused`], result: 'gave-up' as const };
    });
    if (verdict === 'gave-up') assist.record('fleet.warden_driven_gave_up', { sessionId, messageKey });
    return verdict;
  }

  /**
   * A Warden message waits behind a box that does not read idle (a person's half-written text, a terminal open). Nothing is
   * pressed and nothing said until it has waited {@link WAIT_LINE_MS}; then ONE calm Activity line for that message, ever.
   */
  async waited(check: string, sessionId: string, episode: string): Promise<void> {
    const assist = this.assist();
    const now = assist?.nowMs?.();
    if (assist === undefined || now === undefined) return;
    const say = await this.change(assist, sessionId, held => {
      if (held.includes(boxWaitSaid(episode))) return { tokens: held, result: false };
      const since = held.find(token => token.startsWith(boxWaitToken(episode)));
      if (since === undefined) return { tokens: [...held, `${boxWaitToken(episode)}${now}`], result: false };
      if (now - Number(since.slice(boxWaitToken(episode).length)) < WAIT_LINE_MS)
        return { tokens: held, result: false };
      return { tokens: [...held.filter(token => token !== since), boxWaitSaid(episode)], result: true };
    });
    if (!say) return;
    this.noted(
      {
        sessionId,
        outcome: 'held',
        detail: `Ferretry's message (${episode}) has waited over 30 minutes in the queue of a ferret you drive. Nothing was pressed.`,
        reason:
          'The box has not been free to press in all that time (words in it, or somebody has the screen); the Warden never types over them and tells you once.',
      },
      check,
    );
  }

  /** The box read idle again: the wait of this message starts over. */
  async freed(sessionId: string, episode: string): Promise<void> {
    const assist = this.assist();
    if (assist === undefined) return;
    await this.change(assist, sessionId, held => ({
      tokens: held.some(token => token.startsWith(boxWaitToken(episode)))
        ? held.filter(token => !token.startsWith(boxWaitToken(episode)))
        : held,
      result: undefined,
    }));
  }

  /** The Activity line of one key. */
  noted(note: DrivenKeyNote, check: string): void {
    const assist = this.assist();
    assist?.record('fleet.warden_driven_key', { sessionId: note.sessionId, check, outcome: note.outcome });
    assist?.note(note);
  }

  private async tokens(assist: DrivenAssist, sessionId: string): Promise<readonly string[]> {
    return (await assist.memory.read())[sessionId] ?? [];
  }

  /**
   * One read-change-write of ONE ferret's list, in order with every other (see {@link inOrder}): `edit` gets the list as it is
   * NOW and answers the list to keep and a result. A list that is unchanged is not written again. A ferret that is gone keeps nothing.
   */
  private async change<T>(
    assist: DrivenAssist,
    sessionId: string,
    edit: (held: readonly string[]) => { readonly tokens: readonly string[]; readonly result: T },
  ): Promise<T> {
    return await inOrder(async () => {
      const all = await assist.memory.read();
      const held = all[sessionId] ?? [];
      const { tokens, result } = edit(held);
      const next: Record<string, readonly string[]> = { ...all, [sessionId]: kept(tokens) };
      let changed = tokens !== held;
      for (const other of Object.keys(next)) {
        if (other !== sessionId && (await this.alive?.(other).catch(() => undefined)) === false) {
          delete next[other];
          changed = true;
        }
      }
      if (changed) await assist.memory.write(next);
      return result;
    });
  }
}
