/**
 * ONE FERRET’S CHAT, FOLLOWED WITH NO PAGE (`conversation.follow-ferret`): the conversation log and live stream the chat screen
 * keeps itself fresh with, reduced to what `conversation.above-composer` is handed (rows, turn, what the ferret waits on).
 * Voice mode is the caller: a call goes on while the owner is on another page, and its replies are still read from here.
 *
 * Nothing is heard until the transcript has been read once: a reader takes its first look as history, so an empty first
 * look would make the whole conversation new. Sends and the queue are not read (the send ledger's words are not offered
 * to a follower), and nothing is sent or marked for the ferret.
 */
import {
  createLiveActivityHub,
  DaemonCallError,
  type DeviceSync,
  isCarrierOutage,
  TERMINAL_STATUSES,
} from '@ferretry/app';
import { type FerretLiveActivity, FerretsChanged } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  type ConversationAboveComposerProps,
  MessageSent,
  QuestionAnswered,
  QuestionAsked,
} from '../../contract/index.ts';
import { type PendingQuestion, questionAfterRead } from '../questions/question-form.tsx';
import { aboveComposerProps } from './above-composer-props.ts';
import { browserChatCompanionEnvironment } from './browser-refresh-environment.ts';
import { chatCompanionApi, readQuestion } from './chat-reads.ts';
import type { ChatCompanionEnvironment } from './chat-companions.ts';
import { readConversationPage } from './conversation-reads.ts';
import { readConversationRows } from './conversation-rows.ts';
import { ConversationProjection } from './conversation-projection.ts';
import { type ChatSession, questionMayHaveMoved } from './chat-session.ts';
import { drawConversation, emptyDrawMemory } from './conversation-draw.ts';
import { openLiveFerretStream } from './live-ferret-stream.ts';
import type { HeldDraft } from './reply-draft.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** The poll under the live stream: the stream's nudges bring the reads at once, so this only covers a missed one. */
export const FOLLOW_POLL_MS = 10_000;

/**
 * Ferrets' own answer for a ferret it does not have (`GET /v1/ferrets/:ferretId`). Any other 404 (a route this machine
 * does not serve yet, `unknown_route`) and any lost connection say nothing about the ferret.
 */
export const isNoSuchFerret = (error: unknown): boolean =>
  error instanceof DaemonCallError && error.status === 404 && error.code === 'not-found';

/** Ferrets' own answer for a ferret that was deleted, by age or by hand: final, it never comes back under that id. */
export const isDeletedFerret = (error: unknown): boolean =>
  error instanceof DaemonCallError && error.status === 410 && error.code === 'ferret_purged';

export function followFerret(
  client: PluginClient,
  ferretId: string,
  listener: (chat: ConversationAboveComposerProps) => void,
  gone: () => void = () => undefined,
  environment: ChatCompanionEnvironment = browserChatCompanionEnvironment,
  deviceSync?: () => DeviceSync | undefined,
): () => void {
  let stopped = false;
  let left = false;
  let confirming = false;
  const api = chatCompanionApi(client);
  const projection = new ConversationProjection();
  /** The machine's Device Sync, when the hook can reach one: the rows then follow it (below), never the REST page. */
  const live = deviceSync?.();
  /**
   * Something said the ferret may be gone (a read that did not find it, or the wake-up that says so). One more read
   * decides: only Ferrets' own "not found" again is gone, said once, so whoever follows it can stop.
   */
  const confirmGone = (): void => {
    if (stopped || left || confirming) return;
    confirming = true;
    void api.get(ferretId).then(
      () => {
        confirming = false;
      },
      (error: unknown) => {
        confirming = false;
        if (stopped || !(isNoSuchFerret(error) || isDeletedFerret(error))) return;
        left = true;
        gone();
      },
    );
  };
  let session: ChatSession | null = null;
  let entries: readonly TranscriptEntry[] | null = null;
  let draft: HeldDraft | null = null;
  let heard = 0;
  let failed = false;
  let question: PendingQuestion | null = null;
  let questionStatus: string | undefined;
  let asking = 0;
  let memory = emptyDrawMemory();

  const publish = (): void => {
    if (stopped || session === null || entries === null) return;
    const drawn = drawConversation(entries, [], draft, memory, Date.now(), undefined, heard);
    memory = drawn.memory;
    const ended = TERMINAL_STATUSES.has(session.state.status);
    listener(
      aboveComposerProps({
        session,
        entries: drawn.entries,
        sends: [],
        question: ended ? null : question,
        ended,
        live: !failed,
      }),
    );
  };

  /**
   * The question is its own read (as the chat screen does): when the ferret's status moves, at a question wake-up, and with
   * every read of a ferret that stands on a person or has a question shown, for a wake-up can be lost.
   */
  const readAsked = (): void => {
    asking += 1;
    void readQuestion(client, ferretId)
      .then(
        asked => {
          question = questionAfterRead(question, asked);
          publish();
        },
        () => {
          // The last answer stays; the next change of status or question wake-up reads again.
          questionStatus = undefined;
        },
      )
      .finally(() => {
        asking -= 1;
      });
  };

  /**
   * One read of the session, with the latest conversation-log page when no Device Sync carries the rows (never the
   * retired text log). Reads overlap into one; a nudge waits a short settle window so a burst of wake-ups reads once.
   */
  let pending: Promise<void> | undefined;
  let again = false;
  let settle: unknown;
  const read = (): Promise<void> => {
    if (stopped || !environment.visible()) return Promise.resolve();
    if (pending !== undefined) {
      again = true;
      return pending;
    }
    pending = Promise.allSettled([
      api.get(ferretId).catch((error: unknown) => {
        if (isNoSuchFerret(error) || isDeletedFerret(error)) confirmGone();
        throw error;
      }),
      live === undefined ? readConversationPage(client, ferretId, {}) : Promise.resolve(undefined),
    ])
      .then(([seen, page]) => {
        if (stopped) return;
        if (page.status === 'fulfilled' && page.value !== undefined) entries = projection.project(page.value.rows);
        if (seen.status === 'fulfilled' && seen.value.config.id === ferretId) {
          session = seen.value;
          if (seen.value.state.status !== questionStatus) {
            questionStatus = seen.value.state.status;
            readAsked();
          } else if (asking === 0 && questionMayHaveMoved(seen.value, question !== null)) readAsked();
        }
        const reason = [seen, page].find(answer => answer.status === 'rejected')?.reason;
        failed = reason !== undefined && !isCarrierOutage(reason);
        publish();
      })
      .finally(() => {
        pending = undefined;
        if (again && !stopped) {
          again = false;
          void read();
        }
      });
    return pending;
  };
  const control = {
    nudge: (): void => {
      if (stopped || settle !== undefined) return;
      if (environment.setTimeout === undefined) {
        void read();
        return;
      }
      settle = environment.setTimeout(() => {
        settle = undefined;
        void read();
      }, 150);
    },
    stop: (): void => {
      environment.clearInterval(interval);
      if (settle !== undefined) environment.clearTimeout?.(settle);
      visibility();
    },
  };
  const interval = environment.setInterval(() => void read(), FOLLOW_POLL_MS);
  const visibility = environment.onVisibility(() => void read());
  void read();

  /**
   * The conversation's rows: live rows arrive ONLY over the machine's Device Sync (as the chat's `useConversationLog`
   * follows them); the REST latest page is the fallback for a hook with no Device Sync (outside a shell, not connected).
   */
  const leaveSync = ((): (() => void) => {
    if (live === undefined) return () => undefined;
    const id = `conversation:${ferretId}`;
    live.register('conversation', value => readConversationRows(value) !== undefined);
    const take = (): void => {
      const object = live.store.get(id);
      const rows = object?.value === undefined ? undefined : readConversationRows(object.value);
      if (stopped || rows === undefined) return;
      entries = projection.project(rows);
      publish();
    };
    const cancel = live.store.subscribe(take);
    const release = live.acquire();
    const leave = live.store.follow(id);
    // A log the machine cannot give now is asked for again, or a voice call would stay deaf to the replies for good.
    const again = environment.setInterval(() => {
      if (live.store.get(id)?.status === 'gone') live.store.follow(id)();
    }, FOLLOW_POLL_MS);
    take();
    return () => {
      environment.clearInterval(again);
      cancel();
      leave();
      release();
    };
  })();

  const closeStream = openLiveFerretStream(client, ferretId, createLiveActivityHub<FerretLiveActivity>(), {
    transcript: () => control.nudge(),
    draft: next => {
      draft = next;
      publish();
    },
    heard: ms => {
      heard = ms;
    },
  });

  const mine = (payload: { readonly ferret: string }): void => {
    if (payload.ferret === ferretId) control.nudge();
  };
  const changed = (payload: { readonly ferret: string; readonly gone?: true | undefined }): void => {
    if (payload.ferret === ferretId && payload.gone === true) confirmGone();
    mine(payload);
  };
  const asked = (payload: { readonly ferret: string }): void => {
    if (payload.ferret !== ferretId) return;
    readAsked();
    control.nudge();
  };
  const cancels = [
    client.subscribe(MessageSent, mine),
    client.subscribe(FerretsChanged, changed),
    client.subscribe(QuestionAsked, asked),
    client.subscribe(QuestionAnswered, asked),
  ];

  return () => {
    stopped = true;
    control.stop();
    leaveSync();
    closeStream();
    for (const cancel of cancels) cancel();
  };
}
