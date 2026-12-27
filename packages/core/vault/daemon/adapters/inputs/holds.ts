import {
  type Actor,
  type HoldDecision,
  type InputHolds,
  OP_EFFECTS,
  type Op,
  type TargetRef,
} from '@ferretry/kernel/contract';
import type { LoginObserver } from '../../lib/inputs/login-observer.ts';
import type { InputRequestService, InputRequestServiceDependencies } from '../../lib/inputs/service.ts';

/**
 * WHAT THE FERRETS DID TO A SURFACE, as the act runner tells Vault after each completed act (`InputHolds.observed`):
 * today's `loginActs`, which the agent tools told the login observer before each act. It is what voids the short
 * lock on a page the ferret steered (I93, I99, I100) and what a grant fill reads; no tool reports an act by hand.
 *
 * Only a ferret's (or the warden's) op that writes counts, as today only a call that may change a surface did. A
 * `TargetRef` names no ferret, so the act is filed for every session Vault holds something for, on the page it
 * touched (its hosts are not told, so it counts on every host). A page SCRIPT is also kept by the page's key for
 * good, because a script run before the ferret raised its card still voids that card's short lock and that ferret
 * may hold nothing yet: every session then reads that page as scripted (stricter, never looser).
 */
export class HeardActs {
  readonly #scriptedPages = new Set<string>();

  constructor(
    private readonly observer: Pick<LoginObserver, 'acted' | 'sessions'>,
    private readonly sessions: () => Iterable<string>,
  ) {}

  heard(target: TargetRef, op: Op, actor: Actor): void {
    if (actor !== 'ferret' && actor !== 'warden') return;
    const effects: readonly string[] = OP_EFFECTS[op] ?? ['writes'];
    if (!effects.includes('writes')) return;
    const page = target.kind === 'page';
    const script = op === 'script';
    if (page && script) this.#scriptedPages.add(target.key);
    const sessions = new Set([...this.observer.sessions(), ...this.sessions()]);
    for (const session of sessions)
      this.observer.acted(session, page ? 'browser' : 'terminal', script).placed(page ? { id: target.key } : undefined);
  }

  /** The observer as the input service reads it, with the scripted pages no session could be told about. */
  view(observer: LoginObserver): NonNullable<InputRequestServiceDependencies['observer']> {
    const scripted = this.#scriptedPages;
    return {
      delivered: async delivery => await observer.delivered(delivery),
      codeTyped: async typed => await observer.codeTyped(typed),
      shown: async (signIn, facts, matchKey) => await observer.shown(signIn, facts, matchKey),
      tainted: (session, kind, since) =>
        (kind === 'browser' && scripted.size > 0) || observer.tainted(session, kind, since),
      pageSteer: (session, page, since) =>
        scripted.has(page.id) ? 'scripted' : observer.pageSteer(session, page, since),
    };
  }
}

/**
 * The bound `InputHolds` with the kernel's additive, optional `observed` call (rebuild/port-kernel a51f2cfdb), named
 * exactly as the kernel calls it; a local shape until that kernel lands on 5.0 and `InputHolds` carries it itself.
 *
 * - `observed`: after an allowed act's fn settled (a write-only op only when its closed Ack is `done`; never for a
 *   refused or thrown act; a throw is swallowed).
 */
export interface BoundInputHolds extends InputHolds {
  observed?(target: TargetRef, op: Op, actor: Actor): void;
}

/**
 * `InputHolds` (§4.7) over the pending cards: the one rule of the decide table that is left.
 *
 * - A pending card with any non-`code` field refuses every op that writes, whoever asks but the owner's own input
 *   (the ferret, the warden and the owner's tools alike, I119); a card of only codes lets `keys` and `type` through (I32) on a TERMINAL; a PAGE is frozen whole while any card waits on it.
 *
 * **Nothing here refuses a read.** A delivered value takes no hold: no terminal is quarantined, no page is held and no
 * reader is closed while the daemon boots (owner decisions !A607, 2026-11-23, and 2026-12-17: "the 2-minute screen lock
 * blocks everything, which makes everything very slow. You're gonna remove that"). A read is answered whole and the
 * redaction window masks the typed value (docs/input-requests.md, "No lock after an answer").
 *
 * A `TargetRef` names no ferret, so every session with a pending card is asked: a key two ferrets share is held for
 * both, the strict direction.
 */
export class InputHoldsOverService implements BoundInputHolds {
  constructor(
    private readonly service: Pick<InputRequestService, 'openSessions' | 'pendingOn'> & {
      readonly signIns?: Pick<InputRequestService['signIns'], 'hold'>;
    },
    private readonly acts?: HeardActs,
  ) {}

  decide(target: TargetRef, op: Op, actor: Actor): HoldDecision {
    // The owner's own delivery is what the holds protect; nothing holds it.
    if (actor === 'owner-input') return 'allow';
    // One sign-in on this tab: from the first typed value EVERY act is refused (reads, pictures, scripts and the live stream
    // too), except the owner's own; before it, writes are refused as under any card. It opens in the moment the run ends.
    const signIn = this.service.signIns?.hold(target);
    if (signIn === 'closed') return actor === 'owner-viewer' ? 'allow' : { refused: 'input_pending' };
    // An op the table does not name is refused here, as the kernel refuses it before asking.
    if (!Object.hasOwn(OP_EFFECTS, op)) return { refused: 'unknown_op' };
    const effects: readonly string[] = OP_EFFECTS[op];
    if (signIn === 'frozen' && effects.includes('writes')) return { refused: 'input_pending' };
    if (!effects.includes('writes')) return 'allow';
    // Only a TERMINAL lets a ferret type under a code-only card (it may type a code it read). A PAGE tab is frozen
    // whole while a card waits on it: typing too, so no code goes into another box.
    const typing = target.kind === 'terminal' && (op === 'keys' || op === 'type');
    // Every caller but the owner's own input: the card is the owner's to answer, so no tool writes under it, the
    // owner's tools (v4's tool guard asked every caller) and the warden included (I119).
    for (const session of this.service.openSessions())
      if (this.service.pendingOn(session, target, { typing }) !== undefined) return { refused: 'input_pending' };
    return 'allow';
  }

  /** After each completed act: the login observer hears it ({@link HeardActs}). */
  observed(target: TargetRef, op: Op, actor: Actor): void {
    this.acts?.heard(target, op, actor);
  }
}
