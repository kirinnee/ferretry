import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretPrompt } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';

/**
 * WHETHER A FERRET WAITS FOR THE PERSON OR WORKS, asked only for a turn that is nothing but "okay" or a letter. A ferret that asks
 * something while it works (an open question card, a permission, or a last message that ends with a question) WAITS: "okay" is its answer.
 *
 * `unknown` when it cannot be read, or not within {@link ASK_WITHIN_MS}: the words are then sent, because a real "okay" that is lost is
 * worse than a nod that is sent.
 */
export type FerretNow = 'waits' | 'works' | 'unknown';

/** The most a turn waits for the answer: it is on the way out, and the person has already stopped talking. */
const ASK_WITHIN_MS = 500;
/** Rows read to find the last thing the person or the ferret said: tool rows and summaries stand between. */
const ROWS = 40;

interface FerretNowParts {
  readonly prompt: (ferretId: string) => Promise<FerretPrompt | undefined>;
  readonly conversation: () => Pick<ConversationApi, 'transcript' | 'question'> | undefined;
  readonly clock: Pick<Clock, 'after'>;
}

const SPOKEN = /<voice>([\s\S]*?)<\/voice>/gu;
const ASKS = /[?？][\p{Pf}\p{Pe}"'*_`\s]*$/u;

/** Whether a message ends by asking: all of it, or the last line it spoke. */
function endsAsking(message: string): boolean {
  const spoken = [...message.matchAll(SPOKEN)].at(-1)?.[1];
  return ASKS.test(message.replaceAll(/<\/?voice>/gu, '')) || (spoken !== undefined && ASKS.test(spoken));
}

async function read({ prompt, conversation }: FerretNowParts, ferretId: string): Promise<FerretNow> {
  const now = await prompt(ferretId);
  if (now?.turnState === undefined || now.unreadable === true) return 'unknown';
  if (now.turnState !== 'working' || now.dialog !== undefined || now.permissionRequest !== undefined) return 'waits';
  const talk = conversation();
  if (talk === undefined) return 'unknown';
  const id = ferretId as Parameters<typeof talk.transcript>[0];
  const [question, page] = await Promise.all([talk.question(id), talk.transcript(id, { limit: ROWS })]);
  if (question !== undefined) return 'waits';
  if (!page.ok) return 'unknown';
  const last = page.value.messages.findLast(message => message.role === 'user' || message.role === 'assistant');
  if (last === undefined) return 'unknown'; // only tool rows in the part that was read: the last thing said is further back
  return last.role === 'assistant' && endsAsking(last.text) ? 'waits' : 'works';
}

export async function ferretNow(parts: FerretNowParts, ferretId: string): Promise<FerretNow> {
  let cancel: () => void = () => undefined;
  const late = new Promise<FerretNow>(resolve => {
    cancel = parts.clock.after(milliseconds(ASK_WITHIN_MS), () => resolve('unknown'));
  });
  try {
    return await Promise.race([read(parts, ferretId), late]);
  } catch {
    return 'unknown';
  } finally {
    cancel();
  }
}
