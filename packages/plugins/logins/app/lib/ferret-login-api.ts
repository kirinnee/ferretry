/**
 * The calls behind the sign-in card of a chat: read the ferret, read whether its tool shows its "sign-in ended" line, and
 * the three ways a ferret goes on (`GoOnWay`). Every write is the person's own press on this device, through the routes the
 * message box, Resume and Restart already use. No code, key or token is in any of them.
 */
import { FY_REQUEST_ID_HEADER } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type FerretFacts, ferretFactsOf } from './ferret-login.ts';

type Calls = Pick<PluginClient, 'call'>;

/** The ferret's record; `undefined` when it cannot be read now (a card never guesses). */
export const readFerretFacts = async (client: Calls, ferretId: string): Promise<FerretFacts | undefined> => {
  try {
    return ferretFactsOf(await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId }, quiet: true }));
  } catch {
    return undefined;
  }
};

const PromptRead = z.looseObject({ dialog: z.looseObject({ kind: z.string() }).optional() });

/** Whether the daemon reads the tool's own "sign-in ended" line on the ferret's screen now. */
export const readToolSaysEnded = async (client: Calls, ferretId: string): Promise<boolean> => {
  try {
    const read = PromptRead.safeParse(
      await client.call('GET /v1/ferrets/:ferretId/prompt', { params: { ferretId }, quiet: true }),
    );
    return read.success && read.data.dialog?.kind === 'login-ended';
  } catch {
    return false;
  }
};

const NamedRead = z.looseObject({ id: z.string() });
const RestartRead = z.looseObject({
  restarted: z.array(NamedRead),
  queued: z.array(NamedRead),
  failed: z.array(z.looseObject({ id: z.string(), reason: z.string() })),
});

/** What asking for a restart ended with. A queued one is the daemon's to do as soon as it can; asking again never queues a second. */
export type Restart =
  | { readonly kind: 'restarted' | 'waits' }
  | { readonly kind: 'refused'; readonly sentence: string };

const RESTART_GONE = 'It could not be restarted, because it is not running any more.';

/** Tells the running ferret, once per `sendId`: the daemon keeps every id it took and answers a repeat with the first. */
export const tellFerret = async (client: Calls, ferretId: string, message: string, sendId: string): Promise<void> => {
  await client.call('POST /v1/ferrets/:ferretId/send', {
    params: { ferretId },
    body: { message, sendId },
    headers: { [FY_REQUEST_ID_HEADER]: sendId },
  });
};

/** Starts a stopped ferret with the message. One that another device has started meanwhile runs on and is told nothing twice. */
export const startFerret = async (client: Calls, ferretId: string, message: string, sendId: string): Promise<void> => {
  await client.call('POST /v1/ferrets/:ferretId/resume', {
    params: { ferretId },
    body: { message },
    headers: { [FY_REQUEST_ID_HEADER]: sendId },
  });
};

export const restartFerret = async (client: Calls, ferretId: string, requestId: string): Promise<Restart> => {
  const answer = RestartRead.parse(
    await client.call('POST /v1/restarts', {
      body: { scope: 'ids', ids: [ferretId], when: 'now' },
      headers: { [FY_REQUEST_ID_HEADER]: requestId },
    }),
  );
  const mine = (each: { readonly id: string }): boolean => each.id === ferretId;
  if (answer.restarted.some(mine)) return { kind: 'restarted' };
  if (answer.queued.some(mine)) return { kind: 'waits' };
  return { kind: 'refused', sentence: answer.failed.find(mine)?.reason ?? RESTART_GONE };
};

const QueueRead = z.looseObject({ queued: z.array(NamedRead) });

/** Whether the daemon still holds a restart of this ferret; `undefined` when it could not be asked now. */
export const readRestartWaits = async (client: Calls, ferretId: string): Promise<boolean | undefined> => {
  try {
    const { queued } = QueueRead.parse(await client.call('GET /v1/restarts', { quiet: true }));
    return queued.some(each => each.id === ferretId);
  } catch {
    return undefined;
  }
};
