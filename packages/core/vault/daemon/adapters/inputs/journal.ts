import type { StatePort } from '@ferretry/kernel/contract';
import {
  type HoldEvidence,
  HoldEvidenceSchema,
  HoldsFile,
  type InputRaise,
  InputRequestFiles,
  type InputRequestRecord,
  InputRequestRecordSchema,
} from '../../../contract/index.ts';
import type { InputJournal } from '../../lib/inputs/ports.ts';
import type { InputCardState } from './asks.ts';
import {
  type AgendaId,
  INPUT_JOURNAL_EVENT_TYPES,
  INPUT_QUARANTINE_EVENT_TYPES,
  type InputEvent,
  type InputQuarantineEvent,
  type InputRequest,
} from '../../lib/inputs/wire.ts';

/**
 * THE INPUT JOURNAL ON THE VAULT'S OWN STATE (§9.2). Today the input service journals into each session's journal;
 * in 5.0 it keeps `state/vault/input-requests/<id>.json` (the request without any value) and `state/vault/holds.jsonl`
 * (hold evidence, never reset, §9.3). Nothing written here has a field for a value, its length or a digest of it.
 *
 * Holds: `holds.jsonl` carries today's original per-attempt hold id, complete alias set and session identity.
 * Its evidence is self-contained: a request ending or becoming unreadable cannot discard a still-live hold.
 */

/** Which card a request is drawn on: found again through Asks after a restart (`(input, <request id>)`). */
export type CardOf = (requestId: string) => Promise<AgendaId | undefined>;

const TYPE_OF_STATE: Readonly<Record<InputRequestRecord['state'], InputEvent['type']>> = {
  pending: INPUT_JOURNAL_EVENT_TYPES.requested,
  delivering: INPUT_JOURNAL_EVENT_TYPES.delivering,
  delivered: INPUT_JOURNAL_EVENT_TYPES.delivered,
  refused: INPUT_JOURNAL_EVENT_TYPES.refused,
  expired: INPUT_JOURNAL_EVENT_TYPES.expired,
  cancelled: INPUT_JOURNAL_EVENT_TYPES.cancelled,
};

/** The request as the record keeps it: what the ferret asked for, with the card's own words and no value. */
function raiseOf(request: InputRequest): InputRaise {
  return {
    target: request.target,
    prompt: request.prompt,
    fields: request.fields.map(field => ({
      id: field.id,
      ...(field.label === undefined ? {} : { label: field.label }),
      sensitivity: field.sensitivity,
      ...(field.element === undefined ? {} : { element: field.element }),
    })),
    submit: request.submit,
    ...(request.chain === undefined ? {} : { chain: request.chain }),
    ...(request.source === undefined ? {} : { source: { kind: 'sealed' as const, name: request.source.name } }),
  };
}

export class InputStateJournal implements InputJournal {
  readonly #cards = new Map<string, InputCardState>();
  readonly #requestOfCard = new Map<AgendaId, string>();
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write' | 'list' | 'append' | 'lines'>,
    private readonly cardOf: CardOf,
    private readonly now: () => string,
    private readonly restoreCard?: (requestId: string) => Promise<AgendaId | undefined>,
    /** A request ended (any final state, however it ended): make the producer's pieces match, whether or not its card closed. */
    private readonly ended?: (requestId: string) => Promise<void>,
  ) {}

  async publish(sessionId: string, event: InputEvent, request?: InputRequest): Promise<void> {
    const current = await this.record(event.requestId);
    const raise = request === undefined ? current?.raise : raiseOf(request);
    if (raise === undefined) return;
    const remembered = this.#cards.get(event.requestId);
    const card =
      remembered === undefined
        ? current?.card
        : {
            id: remembered.id,
            generation: remembered.card.generation ?? 0,
            title: remembered.card.title,
            ask: remembered.card.ask,
            blocking: remembered.card.blocking,
          };
    const record: InputRequestRecord = {
      format: 1,
      id: event.requestId,
      ferret: sessionId,
      raise,
      state: event.state,
      ...(event.reason === undefined ? {} : { reason: event.reason }),
      raisedAt: (current?.raisedAt ?? request?.raisedAt ?? event.at) as InputRequestRecord['raisedAt'],
      expiresAt: (event.expiresAt ?? current?.expiresAt ?? event.at) as InputRequestRecord['expiresAt'],
      ...(card === undefined ? {} : { card }),
    };
    await this.state.write(InputRequestFiles, InputRequestRecordSchema.parse(record), event.requestId);
    this.#cards.delete(event.requestId);
    if (card !== undefined && record.state !== 'pending') this.#requestOfCard.delete(card.id as AgendaId);
    // Every way a request ends is journalled here, so the one-off agenda is reconciled for each (an owner's dismissal closes no card of
    // ours, and nothing else would ever close its agenda). Total: a failed pass is retried by the next sweep and never fails the end.
    if (record.state !== 'pending' && record.state !== 'delivering')
      await this.ended?.(event.requestId).catch(() => undefined);
  }

  async history(replay: (state: InputEvent['state'], expiresAt: string) => boolean): Promise<readonly InputEvent[]> {
    const events: InputEvent[] = [];
    for await (const record of this.records()) {
      if (!replay(record.state, record.expiresAt)) continue;
      const sessionId = record.ferret;
      // Reconcile the producer's desired generation before constructing the event, so a missing card's NEW id is restored.
      const restored =
        record.card !== undefined && record.state === 'pending' ? await this.restoreCard?.(record.id) : undefined;
      const card = restored ?? (record.card?.id as AgendaId | undefined) ?? (await this.cardOf(record.id));
      if (card === undefined) continue;
      if (record.state === 'pending') this.#requestOfCard.set(card, record.id);
      events.push({
        type: TYPE_OF_STATE[record.state],
        requestId: record.id,
        agendaItemId: card,
        sessionId,
        target: record.raise.target,
        sensitivity: strongest(record.raise),
        submit: record.raise.submit,
        ...(record.raise.source === undefined ? {} : { sealed: record.raise.source.name }),
        state: record.state,
        ...(record.reason === undefined ? {} : { reason: record.reason }),
        expiresAt: record.expiresAt,
        at: record.raisedAt,
      });
    }
    return events;
  }

  async quarantine(sessionId: string, event: InputQuarantineEvent): Promise<void> {
    const request = event.hold.split('/')[0];
    const [name] = event.names;
    if (name === undefined) throw new Error('a hold needs at least one surface name');
    const line: HoldEvidence = HoldEvidenceSchema.parse({
      format: 1,
      ferret: sessionId,
      hold: event.hold,
      names: event.names,
      at: event.at as HoldEvidence['at'],
      target: { kind: 'terminal', key: name },
      event: event.type === INPUT_QUARANTINE_EVENT_TYPES.started ? 'began' : 'ended',
      ...(request !== undefined && /^[0-9a-f]{32}$/u.test(request) ? { request } : {}),
      ...(event.unresolved === true ? { unresolved: true } : { until: event.until as HoldEvidence['until'] }),
    });
    await this.state.append(HoldsFile, line);
  }

  async quarantines(): Promise<readonly InputQuarantineEvent[]> {
    const events: InputQuarantineEvent[] = [];
    for await (const line of this.state.lines(HoldsFile)) {
      if (line.event === 'revealed') continue;
      events.push({
        type: line.event === 'began' ? INPUT_QUARANTINE_EVENT_TYPES.started : INPUT_QUARANTINE_EVENT_TYPES.ended,
        sessionId: line.ferret,
        names: line.names,
        hold: line.hold,
        ...(line.unresolved === true ? { unresolved: true as const } : {}),
        until: line.until ?? this.now(),
        at: line.at,
      });
    }
    return events;
  }

  /** The hold log owns its session identities; request records are never needed to discover or replay it. */
  async quarantineSessions(): Promise<readonly string[]> {
    const sessions = new Set<string>();
    for await (const line of this.state.lines(HoldsFile)) sessions.add(line.ferret);
    return [...sessions];
  }

  /** The prompt a request was raised with, for its card after a restart. */
  async promptOf(requestId: string): Promise<string | undefined> {
    return (await this.record(requestId))?.raise.prompt;
  }

  /** Restore reads the producer's prompt even when the owner's dismissal closed its card while Vault was off. */
  async promptForCard(sessionId: string, id: AgendaId): Promise<string | undefined> {
    const request = this.#requestOfCard.get(id);
    if (request === undefined) return undefined;
    const current = await this.currentCard(request);
    return current?.pending && current.id === id && current.sessionId === sessionId ? current.card.prompt : undefined;
  }

  /** Before the service publishes its request, retain the producer's admitted card for that same journal write. */
  async rememberCard(state: InputCardState): Promise<void> {
    const current = await this.record(state.card.requestId);
    if (current !== undefined)
      await this.state.write(
        InputRequestFiles,
        {
          ...current,
          card: {
            id: state.id,
            generation: state.card.generation ?? 0,
            title: state.card.title,
            ask: state.card.ask,
            blocking: state.card.blocking,
          },
        },
        state.card.requestId,
      );
    this.#cards.set(state.card.requestId, state);
  }

  /** Release a transient raise when the producer ends its card, including a raise whose initial journal write failed. */
  forgetCard(requestId: string, id: AgendaId): void {
    if (this.#cards.get(requestId)?.id === id) this.#cards.delete(requestId);
    this.#requestOfCard.delete(id);
  }

  /** A pure read: expiry and target checks run outside the request queue. Final records still supply the generation counter. */
  async currentCard(requestId: string): Promise<InputCardState | null | undefined> {
    const remembered = this.#cards.get(requestId);
    if (remembered !== undefined) return remembered;
    const record = await this.record(requestId);
    if (record === undefined) return undefined;
    const pending =
      record.state === 'delivering' ||
      (record.state === 'pending' && Date.parse(record.expiresAt) > Date.parse(this.now()));
    if (record.card === undefined) {
      return pending ? null : undefined;
    }
    return {
      sessionId: record.ferret,
      id: record.card.id as AgendaId,
      pending,
      card: {
        requestId: record.id,
        generation: record.card.generation,
        title: record.card.title,
        ask: record.card.ask,
        prompt: record.raise.prompt,
        blocking: record.card.blocking,
        expiresAt: record.expiresAt,
        ...(record.raise.chain === undefined ? {} : { chain: record.raise.chain }),
      },
    };
  }

  async pendingCards(): Promise<readonly string[]> {
    const pending: string[] = [];
    for await (const record of this.records()) {
      if (record.state === 'pending' || record.state === 'delivering') pending.push(record.id);
    }
    return pending;
  }

  /** The boot-only producer-record stream, shared by history replay and desired-key reconciliation. */
  private async *records(): AsyncGenerator<InputRequestRecord> {
    for (const name of await this.state.list(InputRequestFiles)) {
      const record = await this.record(name);
      if (record !== undefined) yield record;
    }
  }

  private async record(id: string): Promise<InputRequestRecord | undefined> {
    const read = await this.state.read(InputRequestFiles, id);
    if (!read.ok) throw new Error('input request record cannot be read');
    return read.value;
  }
}

const RANK = { plain: 0, code: 1, private: 2, secret: 3 } as const;
function strongest(raise: InputRaise): InputEvent['sensitivity'] {
  const all = raise.fields?.map(field => field.sensitivity) ?? [raise.sensitivity ?? 'secret'];
  return all.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'plain');
}
