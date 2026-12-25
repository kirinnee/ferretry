import {
  type AsksApiV2,
  AskIdSchema,
  type AskId,
  NOTICE_LINE_LENGTH,
  NOTICE_TITLE_LENGTH,
  RaiseKeySchema,
  RequestIdSchema,
  RequestLine,
  clipAtWord,
  clipLines,
  unstorablePath,
  UNSTORABLE_TEXT_MESSAGE,
  oneOffRows,
  reconcileOneOff,
  type DesiredOneOff,
} from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/kernel/contract';
import {
  type InputAgendaPort,
  type InputAgentNotifier,
  type InputCard,
  type InputCardResult,
  PASTE_TITLE,
} from '../../lib/inputs/ports.ts';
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
 * A card's context: the daemon's own line first when it has one (a one-line context for the card), then the login it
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
  /** null: a live legacy record whose generation was not stored; keep it until its producer ends or replaces it. */
  currentCard?(requestId: string): Promise<InputCardState | null | undefined>;
  pendingCards?(): Promise<readonly string[]>;
  rememberCard?(state: InputCardState): Promise<void> | void;
  forgetCard?(requestId: string, id: AgendaId): void;
  promptForCard?(sessionId: string, id: AgendaId): Promise<string | undefined>;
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
export interface InputCardState {
  readonly sessionId: string;
  readonly card: InputCard;
  readonly id: AgendaId;
  readonly pending: boolean;
}

const familyOf = (key: string): string | undefined => {
  const request = requestOfInputKey(key);
  return request === undefined ? undefined : inputRaiseKey(request);
};

/**
 * What the owner reads first: the card's own title (cut at a word) and the first sentence of the ask, at a word. An ask that is
 * longer than that line (a paste names its source and its target) is said whole as the first line of the details, so nothing
 * the owner needs to judge is ever cut.
 */
/** The card's own title says what is needed ("Needs a login"); the list needs who: "A ferret needs a login". Another title is kept, cut at a word. */
const titleOf = (title: string): string => {
  const line = oneLine(title);
  const need = /^(Needs|Wants) (.*)$/u.exec(line);
  const said = need === null ? line : `A ferret ${need[1]?.toLowerCase() ?? ''} ${need[2] ?? ''}`;
  return clipAtWord(said, NOTICE_TITLE_LENGTH) || 'Input request';
};

const wordsOf = (card: Pick<InputCard, 'title' | 'ask'>): { title: string; why: string; whole?: string } => {
  const ask = oneLine(card.ask);
  // A paste says first what is pasted and where; its source, size and reference follow, one sentence to a line.
  const pasteEnd = card.title === PASTE_TITLE ? ask.indexOf('. It is ') : -1;
  const first = clipAtWord(pasteEnd < 0 ? ask : ask.slice(0, pasteEnd + 1), NOTICE_LINE_LENGTH);
  const clipped = pasteEnd < 0 ? first !== ask : first !== ask.slice(0, pasteEnd + 1);
  // The reason holds every fact of the ask: the ask page can show nothing else once the request is over.
  // Free text (a path, a name) is never split: only the fixed last sentence of a paste goes to a line of its own.
  const rest = clipped ? ask : pasteEnd < 0 ? '' : ask.slice(pasteEnd + 2);
  const lines = !clipped && rest.endsWith(PASTE_LAST) ? [rest.slice(0, -PASTE_LAST.length - 1), PASTE_LAST] : [rest];
  const why = first === '' ? '' : [first, ...lines.filter(line => line !== '')].join('\n');
  return {
    title: titleOf(card.title),
    why: clipLines(why, MAX_WHY_LENGTH) || 'Input request',
    ...(first === ask ? {} : { whole: clipAtWord(ask, 2_048) }),
  };
};

/** The fixed last sentence of the ask of a paste. */
const PASTE_LAST = 'You type nothing.';

/** The most the reason of an input card may hold (the ask's own limit). */
const MAX_WHY_LENGTH = 2_048;

const desiredOf = (sessionId: string, card: InputCard): DesiredOneOff => {
  const words = wordsOf(card);
  return {
    key: inputRaiseKey(card.requestId, card.generation ?? 0),
    input: {
      kind: 'input',
      title: words.title,
      why: words.why,
      context: contextOf(card, words.whole),
      howToResolve:
        card.title === PASTE_TITLE
          ? 'Open the request, then allow or cancel it. You type nothing.'
          : 'Open the input and type the value in its form. Nothing is sent until you press Send.',
      about: { kind: 'ferret', ref: sessionId },
      urgency: card.blocking ? BLOCKING_URGENCY : 1,
      raisedBy: 'daemon',
    },
    after:
      card.title === PASTE_TITLE
        ? 'Nothing is pasted until you allow it; Ferretry closes this when the request ends.'
        : 'Nothing happens until you type the value in the input; Ferretry closes this when the request ends.',
  };
};

/** The most of the card's words the lead's message carries. */
const QUESTION_LENGTH = 1_200;

/** The send id of the one message that tells a lead its helper needs the owner for a request: once per request, however often it is raised. */
/** How long a card stands, in a lead's words ("; it stands for 10 minutes"); nothing when it is not known. */
const standsWords = (standsMs: number | undefined): string =>
  standsMs === undefined
    ? ''
    : `; it stands for ${String(Math.max(1, Math.round(standsMs / 60_000)))} minute${Math.round(standsMs / 60_000) <= 1 ? '' : 's'}`;

export const leadTellSendId = (ferret: string, requestId: string): string => `input-lead-${ferret}-${requestId}`;

export class InputAsksAdapter implements InputAgendaPort {
  readonly #line = new RequestLine();
  // Producer intents admitted in this process cover the interval before its request journal is published.
  readonly #active = new Map<string, InputCardState>();

  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'close' | 'show' | 'find' | 'oneOff'> &
      Partial<Pick<AsksApiV2, 'notify' | 'ownerReach' | 'passToOwner' | 'tell'>>,
    private readonly records: InputPromptSource,
  ) {}

  async #desired(request: string): Promise<InputCardState | null | undefined> {
    const current =
      this.records.currentCard === undefined ? this.#active.get(request) : await this.records.currentCard(request);
    return current === null ? null : current?.pending === true ? current : undefined;
  }

  async raise(sessionId: string, card: InputCard): Promise<InputCardResult> {
    try {
      if (unstorablePath(card) !== undefined) throw new Error(UNSTORABLE_TEXT_MESSAGE);
      return await this.#line.raise(
        inputRaiseKey(card.requestId),
        async () => {
          const saved = await this.records.currentCard?.(card.requestId);
          const generation = Math.max(
            card.generation ?? 0,
            saved == null ? 0 : (saved.card.generation ?? 0) + (saved.pending ? 0 : 1),
          );
          if (generation >= MAX_INPUT_CARDS)
            return { ok: false, message: 'This request already had as many generations as it may' };
          const current = { ...card, generation };
          RaiseKeySchema.parse(inputRaiseKey(current.requestId, generation));
          const id = await reconcileOneOff(
            this.asks,
            inputRaiseKey(card.requestId),
            familyOf,
            desiredOf(sessionId, current),
          );
          const state: InputCardState = { sessionId, card: current, id: id as string as AgendaId, pending: true };
          await this.records.rememberCard?.(state);
          this.#active.set(card.requestId, state);
          return { ok: true, id: state.id };
        },
        result => result.ok,
      );
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Asks kept no item for this request' };
    }
  }

  /**
   * A value, a code or a phone approval wanted by a ferret that works by itself. The card IS Ferretry's one item (worded as Ferretry's by
   * the service), so nothing else is raised here: the nearest live lead is told once, in one message, and nobody is woken (a stopped lead is
   * passed over by the rule). A ferret the owner drives is left alone. The words are the card's own, never a value. Total.
   */
  async reachOwner(sessionId: string, card: InputCard, id: AgendaId, standsMs?: number): Promise<void> {
    try {
      const reach = await this.asks.ownerReach?.(sessionId);
      // A lead that asked for its helper's place knows: it is not told of its own ask.
      // `tell` takes the lead's ID (`lead` is the call name for the sentence): a ferret whose name is not its id is told by its id.
      if (card.askedBy !== undefined || reach === undefined || reach.allowed || reach.leadId === undefined) return;
      const words = clipAtWord(oneLine(card.ask), QUESTION_LENGTH);
      await this.asks
        .tell?.(
          reach.leadId,
          `${words} It is on the owner's list as Ferretry's own item (${String(id)})${standsWords(standsMs)}. The owner answers it there; ` +
            `a password, a code or a paste goes straight to its place and is never shown to you. ` +
            `The helper waits for it with input_wait on ${String(id)}; you need do nothing. If it runs out unanswered you are told once.`,
          leadTellSendId(sessionId, card.requestId),
        )
        .catch(() => undefined);
    } catch {
      // The card is raised and the value goes to its place whatever happens here; a missed note never fails the request.
    }
  }

  /**
   * The card ran out unanswered: nothing ends unseen. The nearest live lead is told ONCE; with nobody live above, Ferretry's own item says it in words
   * (a question, so the owner's answer is typed to the ferret as text: never a password). Never a value. Total.
   */
  async expired(sessionId: string, card: InputCard, id: AgendaId): Promise<void> {
    try {
      const reach = await this.asks.ownerReach?.(sessionId);
      if (card.askedBy !== undefined || reach === undefined || reach.allowed || reach.unreadable === true) return;
      const words = clipAtWord(oneLine(card.ask), QUESTION_LENGTH);
      if (reach.leadId !== undefined) {
        await this.asks
          .tell?.(
            reach.leadId,
            `${words} Nobody answered in time, so the task (${String(id)}) has ended. The helper's request is over: if it still needs this it will raise it again, and you decide how urgent that is.`,
            `${leadTellSendId(sessionId, card.requestId)}:expired`,
          )
          .catch(() => undefined);
        return;
      }
      if (reach.lead !== undefined) return; // somebody is above but cannot be told by id: nothing to say to a stranger
      await this.asks
        .passToOwner?.(
          sessionId,
          `${words} The task ended unanswered, so this has NOT been done. If it is still needed, say so here and the ferret asks again.`,
        )
        .catch(() => undefined);
    } catch {
      // The request has already ended; a note that cannot be made never fails that.
    }
  }

  async handOver(sessionId: string, key: string, line: string): Promise<void> {
    try {
      await this.asks.notify?.(
        {
          title: HAND_OVER_TITLE,
          why: clipAtWord(line, NOTICE_LINE_LENGTH),
          ...(clipAtWord(line, NOTICE_LINE_LENGTH) === oneLine(line) ? {} : { context: clipLines(line, 2_048) }),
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
    if (ask === undefined) return;
    // An admitted producer intent can end even while its Asks projection cannot be read.
    const admitted = [...this.#active.values()].find(current => current.id === id);
    const key =
      admitted === undefined
        ? (await this.asks.show(ask).catch(() => undefined))?.raiseKey
        : inputRaiseKey(admitted.card.requestId, admitted.card.generation ?? 0);
    const request = requestOfInputKey(key);
    if (request === undefined) {
      await this.asks.close(ask, { reason: 'withdrawn' }, { requestId: `vault.close:${ask}` }).catch(() => undefined);
      return;
    }
    await this.#line
      .end(inputRaiseKey(request), async () => {
        const current = await this.#desired(request);
        const desired = current == null ? undefined : desiredOf(current.sessionId, current.card);
        if (this.#active.get(request)?.id === id) this.#active.delete(request);
        this.records.forgetCard?.(request, id);
        await reconcileOneOff(this.asks, inputRaiseKey(request), familyOf, desired?.key === key ? undefined : desired);
      })
      .catch(() => undefined);
  }

  /** Startup considers producer requests AND all open actual pieces. Reads in a key queue never expire requests. */
  async reconcile(request: string, pending?: (requestId: string) => Promise<boolean>): Promise<AgendaId | undefined> {
    let card: AgendaId | undefined;
    await this.#line.reconcile(
      inputRaiseKey(request),
      async () => ({
        current: await this.#desired(request),
        keep: this.records.currentCard === undefined && (await pending?.(request)) === true,
      }),
      async ({ current, keep }, cancelled) => {
        if (current === null || (keep && current === undefined)) return;
        const id = await reconcileOneOff(
          this.asks,
          inputRaiseKey(request),
          familyOf,
          current === undefined ? undefined : desiredOf(current.sessionId, current.card),
          cancelled,
        );
        card = id as string as AgendaId | undefined;
        if (current !== undefined && id !== undefined && id !== current.id)
          await this.records.rememberCard?.({ ...current, id: id as string as AgendaId });
      },
    );
    return card;
  }

  async sweep(pending?: (requestId: string) => Promise<boolean>): Promise<void> {
    try {
      const requests = new Set((await this.records.pendingCards?.()) ?? []);
      for (const row of await oneOffRows(this.asks, INPUT_KEY_PREFIX)) {
        const request = requestOfInputKey(row.key);
        if (request !== undefined) requests.add(request);
      }
      for (const request of requests) await this.reconcile(request, pending);
    } catch {
      // An unreadable producer/Asks state is retried on the next pass; it never means the request ended.
    }
  }

  async promptOf(sessionId: string, id: AgendaId): Promise<string | undefined> {
    const ask = askOf(id);
    if (ask === undefined) return undefined;
    const durable = await this.records.promptForCard?.(sessionId, id);
    if (durable !== undefined) return durable;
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
