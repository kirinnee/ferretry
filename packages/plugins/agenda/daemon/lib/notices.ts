/**
 * WHERE A NOTICE STANDS (owner, 25 Dec 2026: "convert all notifications to agenda", "anything that requires user action (including ack), should be
 * (1)"). A notice waits for the owner's Got it and counts, unless Asks says that it only tells; then it goes by itself once he has seen it.
 *
 * SEEN IS A FACT OF ITS OWN, beside the ask: a raiser that keeps a notice current finds it by its key, and a closed one would come back as a new
 * notice every few minutes. Only a notice nobody comes back to is really ended (`endsWhenSeen`). Seen is for the exact words that were drawn, by
 * their version, so new words come back.
 */
import {
  AskNotFoundError,
  AskRefusedError,
  type AskFull,
  type AskId,
  type AskRow,
  type AsksApiV2,
  endsWhenSeen,
} from '@ferretry/core-asks/contract/v2';
import type { Instant } from '@ferretry/std';
import type { AgendaRow, NoticeAs, NoticesAct, NoticesFile } from '../../contract/index.ts';

export interface NoticesStore {
  read(): Promise<NoticesFile | undefined>;
  update(change: (current: NoticesFile | undefined) => NoticesFile): Promise<void>;
}

export interface NoticesDeps {
  readonly store: NoticesStore;
  readonly asks: Pick<AsksApiV2, 'show' | 'answer'>;
  readonly now: () => Instant;
  readonly warn: (message: string) => void;
}

/** How many seen marks are kept: the file is read with every list. The marks of notices that are over go first, so one that still stands keeps its own. */
export const SEEN_KEPT = 500;

/** An open notice that is no Request: what this file is about. */
const isPlain = (row: Pick<AskRow, 'type' | 'state' | 'request'>): boolean =>
  row.type === 'notice' && row.state === 'open' && row.request === undefined;

/**
 * A FERRET's notice whose last words are from before notices counted. New words, or an item finished since, are news. The computer's own are never old:
 * whoever raised one ends it once it no longer holds, so what still stands is true and waits for him.
 */
const isOld = (row: AskRow, since: string): boolean => row.raisedBy === 'agent' && (row.saidAt ?? row.at) < since;

/** Where one row stands; nothing for a row that is no open notice. With no file at all it counts: the safe side. */
export function noticeAs(row: AskRow, file: NoticesFile | undefined): NoticeAs | undefined {
  if (!isPlain(row)) return undefined;
  if (row.told === true) return file?.seen[row.id]?.version === row.version ? 'seen' : 'told';
  return file !== undefined && isOld(row, file.since) ? 'old' : 'counts';
}

export class Notices {
  constructor(private readonly deps: NoticesDeps) {}

  /** The file, made at the first call ever: that moment is when notices began to count. It is never moved after. */
  async begin(): Promise<NoticesFile> {
    const held = await this.deps.store.read();
    if (held !== undefined) return held;
    const since = this.deps.now();
    await this.deps.store.update(current => current ?? { format: 1, since, seen: {} });
    return (await this.deps.store.read()) ?? { format: 1, since, seen: {} };
  }

  /** The rows with where each open notice stands. A file that cannot be read never costs the list: every notice then counts, and the log says it. */
  async place(rows: readonly AskRow[]): Promise<readonly AgendaRow[]> {
    if (!rows.some(isPlain)) return rows;
    const file = await this.begin().catch(error => {
      this.deps.warn(`agenda could not read which notices were seen, so every notice counts: ${String(error)}`);
      return undefined;
    });
    return rows.map(row => {
      const as = noticeAs(row, file);
      return as === undefined ? row : { ...row, noticeAs: as };
    });
  }

  /**
   * The owner looked at these, or pressed one Got it for all of them. Answers the ones that need nothing more. One whose words changed since they
   * were drawn is left as it is; one that is over already (another device was first) is done and no error.
   */
  async act({ act, asks }: NoticesAct, by: string): Promise<readonly AskId[]> {
    const done: AskId[] = [];
    const seen: { readonly id: AskId; readonly version: number }[] = [];
    for (const { id, version } of asks) {
      const ask = await this.deps.asks.show(id);
      if (ask === undefined || ask.type !== 'notice') continue;
      if (ask.state !== 'open') {
        done.push(id);
        continue;
      }
      if (!isPlain(ask) || ask.version !== version) continue;
      if (act === 'seen') {
        if (ask.told !== true) continue;
        if (!endsWhenSeen(ask.raiseKey)) {
          seen.push({ id, version });
          done.push(id);
          continue;
        }
      }
      if (await this.gotIt(ask, act, by)) done.push(id);
    }
    if (seen.length > 0) await this.remember(seen);
    return done;
  }

  /** The owner's own Got it. Asks tells no ferret of a bare one, so a look or one press for many starts nobody. */
  private async gotIt(ask: AskFull, act: NoticesAct['act'], by: string): Promise<boolean> {
    const meta = { requestId: `notice.${act}.${ask.id}.${String(ask.version)}`, by };
    try {
      await this.deps.asks.answer(ask.id, { effect: 'done', version: ask.version }, meta);
      return true;
    } catch (error) {
      // Another device was first, or its raiser ended or reworded it in this moment: whether it is over is what the ask says now.
      if (!(error instanceof AskRefusedError || error instanceof AskNotFoundError)) throw error;
      return (await this.deps.asks.show(ask.id))?.state !== 'open';
    }
  }

  private async remember(marks: readonly { readonly id: AskId; readonly version: number }[]): Promise<void> {
    const held = await this.begin();
    const at = this.deps.now();
    const gone = await this.spare(held, marks.filter(({ id }) => held.seen[id] === undefined).length);
    await this.deps.store.update(current => ({
      format: 1,
      since: current?.since ?? held.since,
      seen: {
        ...Object.fromEntries(Object.entries(current?.seen ?? {}).filter(([id]) => !gone.has(id))),
        ...Object.fromEntries(marks.map(({ id, version }) => [id, { version, at }])),
      },
    }));
  }

  /** The marks that make room for `adding` new ones: of notices that are over, the oldest first; only when all still stand, the oldest of them. */
  private async spare({ seen }: NoticesFile, adding: number): Promise<ReadonlySet<string>> {
    const over = Object.keys(seen).length + adding - SEEN_KEPT;
    const gone = new Set<string>();
    if (over <= 0) return gone;
    const oldest = Object.entries(seen)
      .sort(([, a], [, b]) => a.at.localeCompare(b.at))
      .map(([id]) => id as AskId);
    for (const id of oldest) if (gone.size < over && (await this.deps.asks.show(id))?.state !== 'open') gone.add(id);
    for (const id of oldest) if (gone.size < over) gone.add(id);
    return gone;
  }
}
