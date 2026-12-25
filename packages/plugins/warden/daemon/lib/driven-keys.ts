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
}

/** What the gate says about one key. */
export type DrivenGate = 'go' | 'wait' | 'unreadable';

/** How many tokens one ferret keeps: the oldest go first. */
const KEPT_TOKENS = 20;

const keyToken = (messageKey: string): string => `key:${messageKey}=`;

export class DrivenKeys {
  constructor(
    private readonly assist: () => DrivenAssist | undefined,
    private readonly modeOf: (sessionId: string) => Promise<'auto' | 'interactive' | undefined>,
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
    const held = await this.tokens(assist, sessionId);
    if (held.includes(said)) return 'unreadable';
    await this.keep(assist, sessionId, [...held, said]);
    assist.record('fleet.warden_driven_unreadable', { sessionId, check, episode });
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
    const held = await this.tokens(assist, sessionId);
    await this.keep(assist, sessionId, [...held, `${keyToken(messageKey)}pending`]);
  }

  /** The outcome of the key a claim allowed. */
  async settle(sessionId: string, messageKey: string, outcome: string): Promise<void> {
    const assist = this.assist();
    if (assist === undefined) return;
    const held = await this.tokens(assist, sessionId);
    await this.keep(
      assist,
      sessionId,
      held.map(token => (token.startsWith(keyToken(messageKey)) ? `${keyToken(messageKey)}${outcome}` : token)),
    );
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

  private async keep(assist: DrivenAssist, sessionId: string, tokens: readonly string[]): Promise<void> {
    const all = await assist.memory.read();
    await assist.memory.write({ ...all, [sessionId]: tokens.slice(-KEPT_TOKENS) });
  }
}
