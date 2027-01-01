import { PasskeyCeremonyError, passkeySentence } from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { isReachesLine, REACHES_REFUSED, yesWords } from '@ferretry/plugin-remotes/contract';
import { type OpenAsk, PersonEndpoints, type WorkerCard, type WorkerSays, wordsSeen } from '../../contract/index.ts';
import type { YesPasskeyPorts } from './kept-passkey.ts';
import { type SignedYes, signYes } from './sign-yes.ts';

export type WorkerAccessClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;
export const workerAccessApi = (client: WorkerAccessClient) => endpointsClient(PersonEndpoints, client);

/** What came of a press. `moved`: what the worker says of itself is not what was shown, so nothing was signed. */
export type Pressed =
  | { readonly kind: 'done'; readonly until?: number }
  | { readonly kind: 'gone' }
  | { readonly kind: 'moved'; readonly sentence: string }
  | { readonly kind: 'refused'; readonly sentence: string };

const press = (): string => crypto.randomUUID().replaceAll('-', '');

/** The same words, as they are shown. What is signed is what it calls ITSELF: the name it was added under is this machine's word. */
const same = (shown: WorkerCard, now: WorkerSays): boolean =>
  shown.id === now.id &&
  shown.itself === wordsSeen(now.name) &&
  shown.user === wordsSeen(now.user) &&
  shown.reaches === wordsSeen(now.reaches);

const notTaken = (
  { sentence, byWorker }: { readonly sentence: string; readonly byWorker?: true | undefined },
  signed: SignedYes,
): Pressed => ({ kind: 'refused', sentence: byWorker === true ? `${sentence} ${signed.refused()}` : sentence });

const moved = (worker: WorkerCard): Pressed => ({
  kind: 'moved',
  sentence: `${worker.name} says something else of itself now. Read it again, then press again.`,
});

/** Allow: a number of the worker's, the passkey over what the card shows, and the worker's own word. Nothing is allowed before that. */
export async function sayYes(
  client: WorkerAccessClient,
  passkeys: YesPasskeyPorts,
  ask: OpenAsk,
  minutes: number,
): Promise<Pressed> {
  const api = workerAccessApi(client);
  const once = press();
  const drawn = await api.askPress({ params: { ask: ask.ask }, body: { press: once } });
  if (drawn.kind === 'refused') return drawn;
  if (!same(ask.worker, drawn.worker)) return moved(ask.worker);
  const { id, name, user, reaches } = drawn.worker;
  // The list the card shows. A worker that takes commands alone may be older than lists, and is asked as ever.
  const { can } = ask.worker;
  const allows = can.every(each => each === 'run') ? {} : { allows: can };
  const signed = await signYes(
    passkeys,
    yesWords(
      { worker: id, number: drawn.number, name, user, reaches },
      { ferret: ask.ferret, minutes, why: ask.why, ...allows },
    ),
  );
  const answered = await api.answer({
    params: { ask: ask.ask },
    body: { say: 'yes', press: once, minutes, ...allows, proof: signed.proof },
  });
  if (answered.kind === 'refused') return notTaken(answered, signed);
  if (answered.kind !== 'allowed') return { kind: 'gone' };
  signed.remember();
  return { kind: 'done', until: answered.until };
}

/** The person's line of what a worker reaches, signed like a yes and kept on the worker. */
export async function sayReaches(
  client: WorkerAccessClient,
  passkeys: YesPasskeyPorts,
  worker: WorkerCard,
  next: string,
): Promise<Pressed> {
  // Before the passkey is asked for a line the worker would not keep.
  if (!isReachesLine(next)) return { kind: 'refused', sentence: REACHES_REFUSED };
  const api = workerAccessApi(client);
  const once = press();
  const drawn = await api.workerPress({ params: { worker: worker.id }, body: { press: once } });
  if (drawn.kind === 'refused') return drawn;
  if (!same(worker, drawn.worker)) return moved(worker);
  const { id, name, user, reaches } = drawn.worker;
  const signed = await signYes(passkeys, {
    for: 'reaches',
    worker: id,
    number: drawn.number,
    name,
    user,
    reaches,
    next,
  });
  const kept = await api.reaches({ params: { worker: id }, body: { press: once, next, proof: signed.proof } });
  if (kept.kind === 'refused') return notTaken(kept, signed);
  signed.remember();
  return { kind: 'done' };
}

/** `notUsed`: what is said when the person closed the prompt. With it, nothing of the browser's own words is shown. */
export const sentenceOf = (cause: unknown, origin: string, notUsed?: string): string => {
  if (notUsed !== undefined && cause instanceof PasskeyCeremonyError)
    return cause.kind === 'cancelled' ? notUsed : passkeySentence(cause.kind, origin);
  if (cause instanceof PasskeyCeremonyError) return passkeySentence(cause.kind, origin, cause.browser);
  return cause instanceof Error ? cause.message : 'The machine did not answer.';
};
