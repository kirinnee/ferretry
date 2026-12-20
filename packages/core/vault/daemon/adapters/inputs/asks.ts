import {
  type AsksApiV2,
  AskIdSchema,
  type AskId,
  type RaiseInput,
  RaiseKeySchema,
  RequestIdSchema,
} from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/kernel/contract';
import type { InputAgendaPort, InputAgentNotifier, InputCard, InputCardResult } from '../../lib/inputs/ports.ts';
import { type AgendaId, INPUT_PROMPT_MARKER } from '../../lib/inputs/wire.ts';

/** Every raise key Vault makes starts here: its own namespace, so it only ever touches asks it raised. */
const INPUT_KEY_PREFIX = 'vault.input:';

/**
 * The most cards one request may have (the first, and a new one each time a code that did not go through is asked for
 * again). A request past it is refused, so a lookup by key is a bounded probe and never a walk.
 */
export const MAX_INPUT_CARDS = 16;

/** The raise key of a request's `generation`-th card: `vault.input:<request>`, then `vault.input:<request>:<n>`. */
export const inputRaiseKey = (requestId: string, generation = 0): string =>
  `${INPUT_KEY_PREFIX}${requestId}${generation === 0 ? '' : `:${String(generation)}`}`;

/** The request a raise key names, or nothing for a key that is not Vault's input card. */
export function requestOfInputKey(key: string | undefined): string | undefined {
  if (key === undefined || !key.startsWith(INPUT_KEY_PREFIX)) return undefined;
  const [request] = key.slice(INPUT_KEY_PREFIX.length).split(':');
  return request === undefined || request === '' ? undefined : request;
}

/**
 * A card's context: the daemon's own line first when it has one (why a task plan did not fill it), then the login it
 * follows, then the agent's prompt, always last, after {@link INPUT_PROMPT_MARKER} (today's `agenda-adapter.ts`).
 */
const contextOf = (card: Pick<InputCard, 'prompt' | 'chain'>, line?: string): string =>
  [
    ...(line === undefined ? [] : [line]),
    ...(card.chain === undefined ? [] : [`This follows ${card.chain} in the same login.`]),
    `${INPUT_PROMPT_MARKER}${card.prompt}`,
  ].join('\n');

/** The item view shows the title and the subject apart, so the subject is the ask, on one line. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();

/** The title of the owner's hand-over when Ferretry stopped asking for codes. */
const HAND_OVER_TITLE = 'Ferretry stopped asking for sign-in codes';

/** The urgency from which an ask blocks its ferret now (v2 has no `blocking` flag; 2 is "soon", 3 "now"). */
const BLOCKING_URGENCY = 2;

/** Reads back what a card was raised with, from the Vault's own request records (values are never there). */
export interface InputPromptSource {
  /** The prompt of the request a card presents, or nothing when Vault holds no such request. */
  promptOf(requestId: string): Promise<string | undefined>;
}

/** The open card of a request, probing its bounded keys (one `find` each, `limit: 1`), or nothing. */
export async function openInputCard(asks: Pick<AsksApiV2, 'find'>, requestId: string): Promise<AskId | undefined> {
  for (let generation = 0; generation < MAX_INPUT_CARDS; generation += 1) {
    const page = await asks.find({ key: inputRaiseKey(requestId, generation), state: ['open'], limit: 1 });
    const [row] = page.rows;
    if (row !== undefined) return row.id;
  }
  return undefined;
}

/**
 * The input request's card, as an ask of kind `input` (§7.4; today's `InputAgendaAdapter` over the agenda). The daemon
 * words the title and the reason; the agent's own `prompt` rides in the context under "The agent says", never as the
 * reason. The raise key is `vault.input:<request id>` (then `:<n>` for a card raised again), so a raise is idempotent and
 * a restart finds the card again. The value is typed on the input form, never given as an ask answer: Vault's `apply`
 * refuses every answer (see `inputs.ts`).
 *
 * Not carried over (Asks' port has no place for them): the closing note, the daemon's later context line (`note`),
 * and the "Part of" link to the closest open agenda (an Agenda feature).
 */
export class InputAsksAdapter implements InputAgendaPort {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'close' | 'show' | 'find'> & Partial<Pick<AsksApiV2, 'notify'>>,
    private readonly records: InputPromptSource,
  ) {}

  async raise(sessionId: string, card: InputCard): Promise<InputCardResult> {
    const generation = card.generation ?? 0;
    try {
      if (generation >= MAX_INPUT_CARDS)
        return { ok: false, message: 'This request already had as many generations as it may' };
      const raiseKey = RaiseKeySchema.parse(inputRaiseKey(card.requestId, generation));
      const input: RaiseInput = {
        kind: 'input',
        title: oneLine(card.ask).slice(0, 240) || 'Input request',
        why: card.ask.trim().slice(0, 2_048) || 'Input request',
        context: contextOf(card),
        howToResolve: 'Open the input and type the value in its form. Nothing is sent until you press Send.',
        about: { kind: 'ferret', ref: sessionId },
        urgency: card.blocking ? BLOCKING_URGENCY : 1,
        raisedBy: 'daemon',
      };
      const ask = await this.asks.raise(input, {
        requestId: RequestIdSchema.parse(`vault.raise:${raiseKey.slice(INPUT_KEY_PREFIX.length)}`),
        raiseKey,
      });
      return { ok: true, id: ask as string as AgendaId };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Asks kept no item for this request' };
    }
  }

  async handOver(sessionId: string, key: string, line: string): Promise<void> {
    try {
      await this.asks.notify?.(
        {
          title: HAND_OVER_TITLE,
          why: line.trim().slice(0, 2_048),
          about: { kind: 'ferret', ref: sessionId },
          urgency: BLOCKING_URGENCY,
          raisedBy: 'daemon',
        },
        { requestId: RequestIdSchema.parse(`vault.hand-over:${key}`) },
      );
    } catch {
      // A hand-over that cannot be raised is not raised: the ferret was told, and nothing here may fail the rejection.
    }
  }

  async close(_sessionId: string, id: AgendaId, _note: string): Promise<void> {
    const ask = askOf(id);
    if (ask !== undefined)
      await this.asks.close(ask, { reason: 'withdrawn' }, { requestId: `vault.close:${ask}` }).catch(() => undefined);
  }

  async promptOf(sessionId: string, id: AgendaId): Promise<string | undefined> {
    const ask = askOf(id);
    if (ask === undefined) return undefined;
    const full = await this.asks.show(ask).catch(() => undefined);
    const request = requestOfInputKey(full?.raiseKey);
    // Only an open card of THIS ferret that Vault itself raised: a key outside Vault's namespace is never read.
    if (full === undefined || request === undefined || full.state !== 'open') return undefined;
    if (full.about.kind !== 'ferret' || full.about.ref !== sessionId) return undefined;
    return await this.records.promptOf(request);
  }
}

/**
 * The send id of the message that tells a ferret its request ended: the ferret and the card (the request's, as a
 * request opened again on a new card is a new card), so a request is told about once however often it is asked. A follow-up about the same card (a rejected code's new
 * card, the stop) is its own message under `:<followUp>`.
 * Today's outbox key was the card id on that ferret's outbox.
 */
export const inputTellSendId = (ferret: string, card: AgendaId, followUp?: string): string =>
  `input-ended-${ferret}-${card}${followUp === undefined ? '' : `:${followUp}`}`;

/**
 * Tells the raising ferret how its request ended, through Asks (`AsksApiV2.tell`: the same delivery an owner's answer
 * uses, held and retried when the ferret's composer is busy). Total: a ferret that cannot be told is simply not told,
 * and a build whose Asks has no `tell` tells nobody. The words are the service's own and carry no value.
 */
export class InputAgentNotifierAdapter implements InputAgentNotifier {
  constructor(private readonly asks: Pick<AsksApiV2, 'tell'>) {}

  async tell(sessionId: string, agendaId: AgendaId, message: string, followUp?: string): Promise<void> {
    await this.asks
      .tell?.(sessionId as FerretId, message, inputTellSendId(sessionId, agendaId, followUp))
      .catch(() => undefined);
  }
}

const askOf = (id: AgendaId): AskId | undefined => {
  const parsed = AskIdSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
};
