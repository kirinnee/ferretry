/**
 * ONE MESSAGE PER EPISODE, BY CONSTRUCTION (see `MailboxCaller`'s `episode`). The claim is the Mailbox's own fact, written
 * through the state port's one serialised read-modify-write chain for the file, so the check and the claim are one step:
 * two sends of one episode to two ferrets claim it once. It is written BEFORE the send commits anything, so a crash in
 * between loses the notice and never doubles it.
 */
import { createHash } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { EpisodesFile, type EpisodesDocument } from '../../contract/episodes.state.ts';
import { EPISODE_RETENTION_DAYS, MAX_EPISODE_CLAIMS } from '../../contract/port.ts';

const RETENTION_MS = EPISODE_RETENTION_DAYS * 24 * 60 * 60_000;
const EMPTY: EpisodesDocument = { claims: {} };

/** The key an episode is kept under: its words are never stored. */
export const episodeHash = (episode: string): string => createHash('sha256').update(episode).digest('hex');

export type EpisodeClaim = 'claimed' | 'taken' | 'unavailable';

export class EpisodeClaims {
  constructor(
    private readonly deps: {
      readonly state: Pick<StatePort, 'update'>;
      readonly now: () => Instant;
      readonly nowMs: () => number;
    },
  ) {}

  /**
   * Claims `episode` for this ferret and send: `claimed` when nobody had it, `taken` when anybody did (any ferret, any send),
   * `unavailable` when it could not be written (a damaged file, a write that failed, the cap). Never throws.
   */
  async claim(episode: string, ferret: string, sendId: string): Promise<EpisodeClaim> {
    const key = episodeHash(episode);
    const nowMs = this.deps.nowMs();
    let answer: EpisodeClaim = 'unavailable';
    try {
      const updated = await this.deps.state.update(EpisodesFile, current => {
        const document = current ?? EMPTY;
        if (document.claims[key] !== undefined) {
          answer = 'taken';
          return document;
        }
        // Old claims go first; an episode still true after them may be told once more (declared).
        const kept = Object.entries(document.claims).filter(([, claim]) => nowMs - Date.parse(claim.at) < RETENTION_MS);
        if (kept.length >= MAX_EPISODE_CLAIMS) {
          answer = 'unavailable';
          return document;
        }
        answer = 'claimed';
        return { claims: { ...Object.fromEntries(kept), [key]: { ferret, sendId, at: this.deps.now() } } };
      });
      return updated.ok ? answer : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  /**
   * Gives the claim back, only while it still names this ferret and send (the caller proved nothing of the send exists).
   * A release that fails keeps the claim: a lost notice, never a second. Never throws.
   */
  async release(episode: string, ferret: string, sendId: string): Promise<void> {
    const key = episodeHash(episode);
    try {
      await this.deps.state.update(EpisodesFile, current => {
        const claim = current?.claims[key];
        if (current === undefined || claim === undefined || claim.ferret !== ferret || claim.sendId !== sendId)
          return current ?? EMPTY;
        const { [key]: _gone, ...rest } = current.claims;
        return { claims: rest };
      });
    } catch {
      // Kept: see above.
    }
  }
}
