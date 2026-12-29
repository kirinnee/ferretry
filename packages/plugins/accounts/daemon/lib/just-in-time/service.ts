import { type CloseReason, clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { AccountSwitch } from '../../../contract/wire.ts';
import {
  type AccountId,
  placeWords,
  type SignInChain,
  type SignInId,
  type SignInTreeNode,
} from '../../../contract/routes/index.ts';
import type { SignInApprovalStrength } from '../../../contract/sign-in-strength.ts';
import { chainAsk } from '../identity-graph.ts';
import type { JustInTimeGrant, JustInTimeLedger } from './ledger.ts';

/**
 * THE JUST-IN-TIME GRANT (W1-8, docs/input-requests.md "Just-in-time grant"): before a ferret signs in through a
 * chain in a browser profile it needs ONE yes for that chain, asked under the chain's ROOT (W1-6 `chainAsk`).
 *
 * - **One card per ferret, profile and root, and it is standing.** A second site on the same root, asked while the card
 *   is open, is MERGED into the card's `covers`; the yes binds to the listed nodes only. A yes closes the card, so a
 *   root that expires or a ferret that stops is a NEW card next time.
 * - **The account switch** (W1-10, {@link JustInTimeDeps.switchOf}): each account that must sign in is read first. Never
 *   refuses the whole chain (nothing is asked, whatever the strength says); Use automatically asks nothing for its own
 *   sign-in (a chain of other accounts still asks for those); Ask first is the card below.
 * - **Strength** ({@link SignInApprovalStrength}): `app` takes the owner's yes; `passkey` also needs a passkey proof the
 *   caller verified; `off` raises no card and lets an Ask-first account be used.
 * - THE ASK APPROVES NOTHING: the owner's answer arrives through {@link JustInTimeGrants.answer}, not Asks' generic one.
 */

/** What the card says, in the daemon's words: places only, never an account or a value (agenda text is every ferret's). */
export interface JustInTimeCard {
  readonly profile: string;
  readonly root: SignInId;
  /** When this card was first opened (ms and a count): what makes a card raised after the last one closed a new request. */
  readonly episode: string;
  /**
   * Which stop or revoke generation this card belongs to (the sum of the generations covering it). It rides in the
   * standing raise's key, so after a revoke a repeat need can never be handed the OLD, still-open Asks record.
   */
  readonly generation: number;
  /** What the ferret wants, to follow its name in the title ("needs your OK to sign in"). */
  readonly ferretDoes: string;
  /** One sentence: what a yes does. */
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
}

type JustInTimeRaised = { ok: true; id: string } | { ok: false; message: string };

export interface JustInTimeAsksPort {
  raise(ferret: string, card: JustInTimeCard): Promise<JustInTimeRaised>;
  close(id: string, reason: CloseReason, note: string): Promise<void>;
  /**
   * Closes the card ONLY IF it is open at exactly `revision` (the version the owner saw), and says whether THIS call
   * consumed that revision: false when the card was edited since (an agenda edit moves the revision), closed elsewhere, or
   * the call failed. Total: unknown is false. An answer grants only when this is true.
   */
  closeIfRevision(id: string, revision: number, reason: CloseReason, note: string): Promise<boolean>;
  /** The revision (Asks' `version`) and raise time of an OPEN card, as the owner would read it now; none when it is not open. Total. */
  read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined>;
  /** Whether Asks still shows this card as open (a card the owner dismissed elsewhere, or retention closed, is not). Total: unknown is false. */
  isOpen(id: string): Promise<boolean>;
  /** The grant cards Asks still holds open, whoever raised them: after a restart none is answerable. */
  openCards(): Promise<readonly { readonly id: string }[]>;
}

export interface JustInTimeDeps {
  readonly ledger: JustInTimeLedger;
  readonly asks: JustInTimeAsksPort;
  /** The strength in effect now, read each time so a change applies at once. */
  readonly strength: () => SignInApprovalStrength;
  /** What the owner set for an account (the account switch), read each time so a change applies at once. Total. */
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  readonly nowMs: () => number;
}

/** What a ferret's sign-in may do next. */
export type JustInTimeVerdict =
  /** Go ahead: nothing to sign in, already granted, or the owner turned asks off. */
  | { readonly kind: 'clear'; readonly because: 'signed-in' | 'granted' | 'off' | 'automatic' }
  /** An account on this chain is set to Never for ferrets: nothing is filled and nothing is asked. */
  | { readonly kind: 'refused'; readonly message: string }
  /** Wait for the owner's yes on this card, which lists exactly these sign-ins. */
  | { readonly kind: 'asked'; readonly ask: string; readonly covers: readonly SignInId[] }
  | { readonly kind: 'unavailable'; readonly message: string };

export type JustInTimeAnswer =
  | { readonly kind: 'granted'; readonly grant: JustInTimeGrant }
  | { readonly kind: 'declined' }
  /** `passkey` strength and no verified proof: nothing was granted and the card stays open. */
  | { readonly kind: 'passkey-needed' }
  /**
   * The card the owner answered is not the card that stands now (it was merged and re-worded, or it closed and a new
   * one opened): NOTHING was granted and the card stays open. `ask` and `covers` are what stands, to show again.
   */
  | { readonly kind: 'changed'; readonly ask: string; readonly covers: readonly SignInId[] }
  | { readonly kind: 'no-card' };

/** One open card as the Requests modal draws it: who asked, the sign-ins it covers (root first, with their accounts) and the revision to answer. */
export interface JustInTimeCardView {
  readonly ask: string;
  readonly revision: number;
  readonly raisedAt: string;
  readonly ferret: string;
  readonly profile: string;
  readonly root: SignInId;
  /** The nodes the card lists, in the order the yes covers them: root first. */
  readonly nodes: readonly SignInTreeNode[];
}

/**
 * The passkey proof of an answer: a verdict, or a claim made only if and when it is needed (a stale answer, or one at
 * a strength that asks none, must not spend a proof).
 */
export type PasskeyProof = boolean | (() => boolean);

/**
 * What the owner saw when they answered: the card's ask, the revision (Asks' `version`) they read and the sign-ins it
 * listed. A yes binds to exactly this, and consumes exactly that revision.
 */
export interface JustInTimeSeen {
  readonly ask: string;
  readonly revision: number;
  readonly covers: readonly SignInId[];
}

const ENDED = 'The ferret stopped, or the owner took the grant back.';

const sameCovers = (a: readonly SignInId[], b: readonly SignInId[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

interface Card {
  readonly ferret: string;
  readonly registry?: string;
  readonly profile: string;
  readonly root: SignInId;
  readonly ask: string;
  readonly episode: string;
  readonly covers: readonly SignInId[];
}

const cardKey = (ferret: string, profile: string, root: SignInId): string => JSON.stringify([ferret, profile, root]);

const placesOf = (nodes: readonly SignInTreeNode[], covers: readonly SignInId[]): string =>
  covers
    .map(id => nodes.find(node => node.signIn === id))
    .filter((node): node is SignInTreeNode => node !== undefined)
    .map(node => placeWords(node.place).replace(/^(?:on|for) /u, ''))
    .join(' → ');

export class JustInTimeGrants {
  /** The open cards. Memory only: a restart forgets them with the grants, and a raise finds the standing ask again. */
  readonly #open = new Map<string, Card>();
  /** What each open card says of the nodes it lists, kept so a merge can re-word the whole card. */
  readonly #nodes = new Map<string, readonly SignInTreeNode[]>();
  /** Cards opened so far, so two opened in the same millisecond are still two episodes. */
  #opened = 0;
  /** The last `need` or answer queued per card: one runs at a time, so a merge or an answer always sees the card the last one left. */
  readonly #queue = new Map<string, Promise<unknown>>();
  /**
   * A generation per ferret, per (ferret, profile) and per card, bumped SYNCHRONOUSLY by a stop or a revoke before any await.
   * A `need` or an answer takes a stamp of its three generations when it is called and may publish a card or grant only
   * while the stamp still holds: whatever began before a bump can never outlive it.
   */
  readonly #epoch = new Map<string, number>();
  /** Ask ids a stop or a revoke voided: never registered or answered again, whatever Asks hands back (memory only, like the grants). */
  readonly #voided = new Set<string>();

  constructor(private readonly deps: JustInTimeDeps) {}

  /** What `ferret` may do about signing in through `chain` (a W1-6 chain) right now. */
  need(ferret: string, chain: SignInChain): Promise<JustInTimeVerdict> {
    const key = cardKey(ferret, chain.profile, chain.root);
    const valid = this.#stamp(ferret, chain.profile, key);
    return this.#serial(key, async () => await this.#need(key, ferret, chain, valid));
  }

  /**
   * Whether the owner is asked for THIS sign-in and answers with one press: the account's switch is Ask first, the strength is the
   * app's, and no live grant of this ferret in this profile covers it (a grant fills as it always did). Never or Use automatically, a
   * passkey or no strength, a grant: no. A reading that fails is no.
   */
  async askedFirst(ferret: string, profile: string, signIn: SignInId, account: AccountId): Promise<boolean> {
    if (this.deps.strength() !== 'app') return false;
    if ((await this.deps.switchOf(account)) !== 'ask-first') return false;
    return !this.deps.ledger.covers(ferret, profile, signIn, this.deps.nowMs());
  }

  /** Whether a live grant already covers EVERY sign-in of this chain for this ferret and profile. A read: nothing is raised or spent. */
  covers(ferret: string, chain: SignInChain): boolean {
    const now = this.deps.nowMs();
    return chain.nodes.every(node => this.deps.ledger.covers(ferret, chain.profile, node.signIn, now, chain.registry));
  }

  /** A use's generation and live grant. A revoke/stop invalidates it synchronously, even if a new grant arrives. */
  lease(ferret: string, chain: SignInChain): () => boolean {
    const valid = this.#stamp(ferret, chain.profile, cardKey(ferret, chain.profile, chain.root));
    return () =>
      valid() &&
      chain.nodes.every(node => {
        const setting = this.deps.switchOf(node.account.id);
        return (
          setting !== 'never' &&
          (setting === 'auto' ||
            this.deps.strength() === 'off' ||
            this.deps.ledger.covers(ferret, chain.profile, node.signIn, this.deps.nowMs(), chain.registry))
        );
      });
  }

  /** The generations that cover a card; `valid()` is true until a stop or a revoke over it has run. */
  #stamp(ferret: string, profile: string, key: string): () => boolean {
    const keys = [JSON.stringify([ferret]), JSON.stringify([ferret, profile]), key];
    const taken = keys.map(each => this.#epoch.get(each) ?? 0);
    return () => keys.every((each, index) => (this.#epoch.get(each) ?? 0) === taken[index]);
  }

  /** The generation a card under (ferret, profile, key) is raised in: it moves whenever a stop or a revoke covering the card runs. */
  #generation(ferret: string, profile: string, key: string): number {
    return [JSON.stringify([ferret]), JSON.stringify([ferret, profile]), key].reduce(
      (sum, each) => sum + (this.#epoch.get(each) ?? 0),
      0,
    );
  }

  #bump(key: string): void {
    this.#epoch.set(key, (this.#epoch.get(key) ?? 0) + 1);
  }

  /** Runs `work` after the earlier work on this card: raises and answers never interleave on one key. */
  #serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (this.#queue.get(key) ?? Promise.resolve()).then(work);
    const tail = run.catch(() => undefined);
    this.#queue.set(key, tail);
    void tail.then(() => {
      if (this.#queue.get(key) === tail) this.#queue.delete(key);
    });
    return run;
  }

  async #need(key: string, ferret: string, chain: SignInChain, valid: () => boolean): Promise<JustInTimeVerdict> {
    if (!valid()) return { kind: 'unavailable', message: ENDED };
    const ask = chainAsk(chain);
    if (ask === undefined) return { kind: 'clear', because: 'signed-in' };
    const switches = new Map<SignInId, AccountSwitch>(
      await Promise.all(
        ask.covers.map(async (id): Promise<readonly [SignInId, AccountSwitch]> => {
          const node = chain.nodes.find(each => each.signIn === id);
          return [id, node === undefined ? 'ask-first' : await this.deps.switchOf(node.account.id)];
        }),
      ),
    );
    const switchOf = (id: SignInId): AccountSwitch => switches.get(id) ?? 'ask-first';
    const never = ask.covers.find(id => switchOf(id) === 'never');
    if (never !== undefined)
      return {
        kind: 'refused',
        message: `Signing in ${placesOf(chain.nodes, [never]) || 'here'} is set to Never for ferrets, so nothing was filled. Ask the owner to change it if you need it.`,
      };
    if (this.deps.strength() === 'off') return { kind: 'clear', because: 'off' };
    const now = this.deps.nowMs();
    const asking = ask.covers.filter(id => switchOf(id) !== 'auto');
    if (asking.length === 0) return { kind: 'clear', because: 'automatic' };
    const uncovered = asking.filter(id => !this.deps.ledger.covers(ferret, chain.profile, id, now, chain.registry));
    if (uncovered.length === 0) return { kind: 'clear', because: 'granted' };
    const known = await this.#standing(key);
    if (!valid()) return { kind: 'unavailable', message: ENDED };
    if (known !== undefined && known.registry !== chain.registry)
      return {
        kind: 'unavailable',
        message: 'A request for a different destination is open. Answer it before requesting another registry.',
      };
    const episode = known?.episode ?? `${String(now)}-${String(this.#opened++)}`;
    const covers = [...(known?.covers ?? []), ...uncovered.filter(id => known?.covers.includes(id) !== true)];
    const nodes = [
      ...(this.#nodes.get(key) ?? []),
      ...chain.nodes.filter(n => this.#nodes.get(key)?.every(o => o.signIn !== n.signIn) ?? true),
    ];
    const raised = await this.deps.asks.raise(ferret, {
      profile: chain.profile,
      root: chain.root,
      episode,
      generation: this.#generation(ferret, chain.profile, key),
      ferretDoes: chain.registry === undefined ? 'needs your OK to sign in' : 'needs access to a registry',
      // A registry is a destination for a saved token: the owner must see all of it, so it is whole in the first detail.
      why:
        chain.registry === undefined
          ? `One yes lets it sign in on ${clipAtWord(placesOf(nodes, covers), 80)}, for up to 8 hours.`
          : `A yes sends the saved token to ${clipAtWord(chain.registry, 70)}, for up to 8 hours.`,
      context:
        chain.registry === undefined
          ? [
              `Browser profile: ${chain.profile}`,
              `Sites: ${placesOf(nodes, covers)}`,
              'A yes covers every site signed in there, until the ferret stops or 8 hours pass.',
            ].join('\n')
          : [
              `Registry: ${chain.registry}`,
              'The saved token goes only to that registry, until the ferret stops or 8 hours pass.',
              'No other registry is approved.',
            ].join('\n'),
      howToResolve: 'Open the request and answer yes or no.',
    });
    if (!raised.ok) return { kind: 'unavailable', message: raised.message };
    // Asks handed back a record a stop or a revoke voided (still open, its close pending): never publish it. Fail closed;
    // the ferret's next need raises under the new generation.
    if (this.#voided.has(raised.id)) {
      await this.deps.asks.close(raised.id, 'source-gone', 'The ferret stopped or the grant was taken back.');
      return { kind: 'unavailable', message: ENDED };
    }
    // A stop or a revoke ran while the raise was in flight: the card exists in Asks now, so take it down and publish nothing.
    if (!valid()) {
      await this.deps.asks.close(raised.id, 'source-gone', 'The ferret stopped or the grant was taken back.');
      return { kind: 'unavailable', message: ENDED };
    }
    this.#open.set(key, {
      ferret,
      profile: chain.profile,
      root: chain.root,
      ask: raised.id,
      episode,
      covers,
      ...(chain.registry === undefined ? {} : { registry: chain.registry }),
    });
    this.#nodes.set(key, nodes);
    return { kind: 'asked', ask: raised.id, covers };
  }

  /**
   * The owner's answer to the card they SAW (`saw`: its ask and the sign-ins it listed). A yes grants EXACTLY those
   * sign-ins and only while that same card stands: another ask, or other covers, is `changed` and grants nothing. A
   * card Asks shows as closed is never granted on. At `passkey` strength it needs `passkeyProven` (the route checks the
   * proof, never this class).
   *
   * An answer runs in the card's own queue, so it never overlaps a raise, and it grants only when Asks says THIS call
   * consumed the revision the owner saw ({@link JustInTimeAsksPort.closeIfRevision}): a card edited in the agenda or
   * dismissed in between grants nothing. A stop or a revoke that ran after the answer was called wins: its generation
   * moved, so nothing is granted, whatever Asks answered.
   */
  answer(
    who: { readonly ferret: string; readonly profile: string; readonly root: SignInId },
    saw: JustInTimeSeen,
    yes: boolean,
    passkeyProven: PasskeyProof,
  ): Promise<JustInTimeAnswer> {
    const key = cardKey(who.ferret, who.profile, who.root);
    const valid = this.#stamp(who.ferret, who.profile, key);
    return this.#serial(key, async () => await this.#answer(key, who, saw, yes, passkeyProven, valid));
  }

  async #answer(
    key: string,
    who: { readonly ferret: string; readonly profile: string; readonly root: SignInId },
    saw: JustInTimeSeen,
    yes: boolean,
    passkeyProven: PasskeyProof,
    valid: () => boolean,
  ): Promise<JustInTimeAnswer> {
    const card = await this.#standing(key);
    // A stop or a revoke since this answer began took the card away (or it is an answer from before one): not ours to grant on.
    if (!valid() || card === undefined || this.#open.get(key) !== card || this.#voided.has(saw.ask))
      return { kind: 'no-card' };
    if (card.ask !== saw.ask || !sameCovers(card.covers, saw.covers))
      return { kind: 'changed', ask: card.ask, covers: card.covers };
    if (
      yes &&
      this.deps.strength() === 'passkey' &&
      !(typeof passkeyProven === 'function' ? passkeyProven() : passkeyProven)
    )
      return { kind: 'passkey-needed' };
    const consumed = await this.deps.asks.closeIfRevision(
      card.ask,
      saw.revision,
      yes ? 'approved' : 'refused',
      yes ? 'Answered: you said yes.' : 'Answered: you said no.',
    );
    if (!consumed) {
      // The card moved on since the owner read it (edited in the agenda) or closed elsewhere: nothing is granted.
      const now = await this.#standing(key);
      return now === undefined ? { kind: 'no-card' } : { kind: 'changed', ask: now.ask, covers: now.covers };
    }
    if (this.#open.get(key) === card) this.#forget(key);
    // A stop or a revoke ran while the close was in flight: no grant. No await sits between this check and the grant.
    if (!valid()) return { kind: 'no-card' };
    if (!yes) return { kind: 'declined' };
    return {
      kind: 'granted',
      grant: this.deps.ledger.grant(
        { ...who, ...(card.registry === undefined ? {} : { registry: card.registry }) },
        card.covers,
        this.deps.nowMs(),
      ),
    };
  }

  /**
   * The open cards, as the modal reads them: each with the revision Asks holds now. A card Asks no longer shows as open is
   * dropped here and forgotten. The nodes are in cover order, so the chain reads root first.
   */
  async cards(): Promise<readonly JustInTimeCardView[]> {
    const views: JustInTimeCardView[] = [];
    for (const [key, card] of [...this.#open]) {
      const read = await this.deps.asks.read(card.ask).catch(() => undefined);
      // Gone, or replaced while Asks was read: not this card to show.
      if (read === undefined || this.#open.get(key) !== card) continue;
      const nodes = card.covers.flatMap(id => this.#nodes.get(key)?.find(node => node.signIn === id) ?? []);
      views.push({ ask: card.ask, ferret: card.ferret, profile: card.profile, root: card.root, nodes, ...read });
    }
    return views.toSorted((a, b) => a.raisedAt.localeCompare(b.raisedAt) || a.ask.localeCompare(b.ask));
  }

  /** The owner took a grant back (and withdraws a card waiting for the same chain). */
  async revoke(ferret: string, profile: string, root?: SignInId): Promise<number> {
    // Everything below up to the first await is synchronous: the generation moves, the grants go and EVERY affected card is
    // dropped before any close is awaited, so no answer or raise from before this call can grant or publish after it.
    this.#bump(root === undefined ? JSON.stringify([ferret, profile]) : cardKey(ferret, profile, root));
    const gone = this.deps.ledger.revoke(ferret, profile, root);
    const cards = this.#take(
      card => card.ferret === ferret && card.profile === profile && (root === undefined || card.root === root),
    );
    await this.#closeAll(cards, 'withdrawn', 'Taken back.');
    return gone.length;
  }

  /** The ferret stopped or is gone: its grants end and its cards close. */
  async ferretEnded(ferret: string): Promise<void> {
    this.#bump(JSON.stringify([ferret]));
    this.deps.ledger.ferretEnded(ferret);
    const cards = this.#take(card => card.ferret === ferret);
    await this.#closeAll(cards, 'source-gone', 'The ferret stopped.');
  }

  /** The grants that ran out their 8 hours are forgotten; the next sign-in asks again. */
  sweep(): readonly JustInTimeGrant[] {
    return this.deps.ledger.sweep(this.deps.nowMs());
  }

  /** Closes the cards Asks still holds open from before a restart: no one can answer them, so none may wait for ever. */
  async closeOrphans(): Promise<void> {
    for (const card of await this.deps.asks.openCards().catch(() => [])) {
      if ([...this.#open.values()].some(held => held.ask === card.id)) continue;
      await this.deps.asks.close(card.id, 'source-gone', 'The request did not survive a restart.');
    }
  }

  /** The open card under `key`, or none: a card Asks shows as closed (answered elsewhere, dismissed, retired) is dropped. */
  async #standing(key: string): Promise<Card | undefined> {
    const card = this.#open.get(key);
    if (card === undefined) return undefined;
    if (await this.deps.asks.isOpen(card.ask).catch(() => false)) return card;
    if (this.#open.get(key) === card) this.#forget(key);
    return undefined;
  }

  #forget(key: string): void {
    this.#open.delete(key);
    this.#nodes.delete(key);
  }

  /** Drops the cards `match` names, all at once and without awaiting, and hands them back to be closed. */
  #take(match: (card: Card) => boolean): Card[] {
    const taken: Card[] = [];
    for (const [key, card] of [...this.#open]) {
      if (!match(card)) continue;
      this.#forget(key);
      this.#voided.add(card.ask);
      taken.push(card);
    }
    return taken;
  }

  async #closeAll(cards: readonly Card[], reason: CloseReason, note: string): Promise<void> {
    for (const card of cards) await this.deps.asks.close(card.ask, reason, note);
  }
}
