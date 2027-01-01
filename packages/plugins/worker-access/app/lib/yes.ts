import { PasskeyCeremonyError, passkeySentence } from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type OpenAsk, PersonEndpoints, type WorkerCard, wordsSeen } from '../../contract/index.ts';
import type { YesPasskeyPorts } from './kept-passkey.ts';
import { signYes } from './sign-yes.ts';

export type WorkerAccessClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;
export const workerAccessApi = (client: WorkerAccessClient) => endpointsClient(PersonEndpoints, client);

/** What came of a press. `moved`: what the worker says of itself is not what was shown, so nothing was signed. */
export type Pressed =
  | { readonly kind: 'done'; readonly until?: number }
  | { readonly kind: 'gone' }
  | { readonly kind: 'moved'; readonly sentence: string }
  | { readonly kind: 'refused'; readonly sentence: string };

const press = (): string => crypto.randomUUID().replaceAll('-', '');

/** The same words, as they are shown. */
const same = (shown: WorkerCard, now: WorkerCard): boolean =>
  shown.id === now.id &&
  shown.name === wordsSeen(now.name) &&
  shown.user === wordsSeen(now.user) &&
  shown.reaches === wordsSeen(now.reaches);

const moved = (worker: WorkerCard): Pressed => ({
  kind: 'moved',
  sentence: `${worker.name} says something else of itself now. Read the card again, then press it again.`,
});

/** Where the browser may have offered more than one passkey, the likeliest mistake is the one that unlocks. */
const WRONG_ONE = 'If you took your passkey for unlocking: take the one named “Ferretry, worker computers”.';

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
  const guessed = passkeys.store.read() === undefined;
  const { id, name, user, reaches } = drawn.worker;
  const signed = await signYes(passkeys, {
    for: 'run',
    worker: id,
    number: drawn.number,
    name,
    user,
    reaches,
    ferret: ask.ferret,
    minutes,
    why: ask.why,
  });
  const answered = await api.answer({
    params: { ask: ask.ask },
    body: { say: 'yes', press: once, minutes, proof: signed.proof },
  });
  if (answered.kind === 'refused')
    return guessed ? { kind: 'refused', sentence: `${answered.sentence} ${WRONG_ONE}` } : answered;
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
  const api = workerAccessApi(client);
  const once = press();
  const drawn = await api.workerPress({ params: { worker: worker.id }, body: { press: once } });
  if (drawn.kind === 'refused') return drawn;
  if (!same(worker, drawn.worker)) return moved(worker);
  const guessed = passkeys.store.read() === undefined;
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
  if (kept.kind === 'refused') return guessed ? { kind: 'refused', sentence: `${kept.sentence} ${WRONG_ONE}` } : kept;
  signed.remember();
  return { kind: 'done' };
}

export const sentenceOf = (cause: unknown, origin: string): string => {
  if (cause instanceof PasskeyCeremonyError) return passkeySentence(cause.kind, origin, cause.browser);
  return cause instanceof Error ? cause.message : 'The machine did not answer.';
};
