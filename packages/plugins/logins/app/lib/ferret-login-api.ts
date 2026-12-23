/**
 * The calls behind the sign-in card of a chat: read the ferret, read whether its tool shows its "sign-in ended" line, and
 * the three ways a ferret goes on (`GoOnWay`). Every write is the person's own press on this device, through the routes the
 * message box, Resume and Restart already use. No code, key or token is in any of them.
 */
import { FY_REQUEST_ID_HEADER } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type FerretFacts, ferretFactsOf, type GoOnWay } from './ferret-login.ts';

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

/** What a press ended with: the ferret goes on, or the sentence that says why not yet. */
export type WentOn = { readonly ok: true } | { readonly ok: false; readonly sentence: string };

const RESTART_WAITS = 'It still has work running, so it restarts when that work ends. Press the button again then.';
const RESTART_GONE = 'It could not be restarted, because it is not running any more.';

const send = async (client: Calls, ferretId: string, message: string, sendId: string): Promise<void> => {
  await client.call('POST /v1/ferrets/:ferretId/send', {
    params: { ferretId },
    body: { message, sendId },
    headers: { [FY_REQUEST_ID_HEADER]: sendId },
  });
};

/**
 * One press. `sendId` belongs to the press that is still unanswered: the same one again is the same message, so a lost
 * answer and a second press never tell the ferret twice.
 */
export const goOn = async (
  client: Calls,
  ferretId: string,
  way: GoOnWay,
  message: string,
  sendId: string,
  /** The restart is done: a press after a failed message only sends the message. */
  restarted: () => void,
): Promise<WentOn> => {
  if (way === 'resume') {
    await client.call('POST /v1/ferrets/:ferretId/resume', {
      params: { ferretId },
      body: { message },
      headers: { [FY_REQUEST_ID_HEADER]: sendId },
    });
    return { ok: true };
  }
  if (way === 'restart') {
    const answer = RestartRead.parse(
      await client.call('POST /v1/restarts', {
        body: { scope: 'ids', ids: [ferretId], when: 'now' },
        headers: { [FY_REQUEST_ID_HEADER]: `${sendId}-restart` },
      }),
    );
    const failed = answer.failed.find(each => each.id === ferretId);
    if (failed !== undefined) return { ok: false, sentence: failed.reason };
    if (answer.queued.some(each => each.id === ferretId)) return { ok: false, sentence: RESTART_WAITS };
    if (!answer.restarted.some(each => each.id === ferretId)) return { ok: false, sentence: RESTART_GONE };
    restarted();
  }
  await send(client, ferretId, message, sendId);
  return { ok: true };
};
