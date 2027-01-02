import {
  AgendaActionRequestSchema,
  AgendaReadItemSchema,
  AskDocumentReadSchema,
  AskDocumentSchema,
  callOnce,
  isMachineAgendaId,
  MAY_HAVE_APPLIED_WORDS,
  type AgendaActionRequest,
  type AgendaListSnapshot,
  type AgendaReadItem,
  type AskDocument,
  type AskDocumentRead,
} from '@ferretry/core-asks/contract';
import { AgendaListReadSchema } from '@ferretry/core-asks/contract/list-read';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { AskRowSchema } from '../../contract/v2/find.ts';
import type { OpenItems } from '../../contract/v2/open-items.ts';
import type { DocumentPutResult, IAgendaGateway, OpenCount } from './ports.ts';

const PutAnswerSchema = z.strictObject({
  etag: z.string(),
  changed: z.boolean(),
  warnings: z.array(z.string()).optional(),
});

/** An older daemon answers the question with the whole board: that is no count. */
const OpenCountSchema = z.strictObject({
  open: z.number().int().nonnegative(),
  putOff: z.number().int().nonnegative(),
});
/** The whole list, with its numbers. */
const OpenItemsSchema = OpenCountSchema.extend({
  items: z.array(
    z.object(
      AskRowSchema.pick({
        id: true,
        type: true,
        title: true,
        waiting: true,
        snoozedUntil: true,
        from: true,
        raisedBy: true,
        at: true,
        reply: true,
      }).shape,
    ),
  ),
});

/**
 * Speaks the agenda routes through the plugin client (§2.3): the ferret's own board and the machine ledger.
 *
 * Both ends are parsed against the contract's schemas, so a daemon answering with an error envelope is a stated
 * failure rather than a crash inside rendering. WHO is acting is the credential the shell presents (a ferret's own
 * `fys_` bearer, or the owner's), never a header this CLI sets, so nothing here can raise an item as someone else.
 */
export class RouteAgendaGateway implements IAgendaGateway {
  constructor(
    private readonly client: PluginClient,
    /** `FY_SESSION_ID`: the ferret this CLI runs inside, absent at the person's own shell. */
    private readonly ownFerretId: string | undefined,
    /** Said to whoever runs the command (stderr) when an answer MAY have gone through and the board is shown instead. */
    private readonly said: (sentence: string) => void = () => undefined,
    /** Waits between the sends of an answer whose first attempt is still running (the shell's `sleep`); absent, it does not wait. */
    private readonly pause?: (ms: number) => Promise<void>,
  ) {}

  async snapshot(ferretId: string): Promise<AgendaListSnapshot> {
    this.#requireMachineOwner(ferretId);
    const answer = isMachineAgendaId(ferretId)
      ? await this.client.call('GET /v1/machine/agenda')
      : await this.client.call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId } });
    return AgendaListReadSchema.parse(answer);
  }

  async readItem(ferretId: string, id: string): Promise<AgendaReadItem> {
    this.#requireMachineOwner(ferretId);
    const answer = isMachineAgendaId(ferretId)
      ? await this.client.call('GET /v1/machine/agenda/:id', { params: { id } })
      : await this.client.call('GET /v1/ferrets/:ferretId/agenda/:id', { params: { ferretId, id } });
    const item = AgendaReadItemSchema.parse(answer);
    if (item.id !== id) throw new Error('daemon returned another agenda item');
    return item;
  }

  async apply(ferretId: string, request: AgendaActionRequest): Promise<AgendaListSnapshot> {
    this.#requireMachineOwner(ferretId);
    const body = AgendaActionRequestSchema.parse(request);
    // One id per call, on every send of it: a human's answer is applied once per id (docs/agenda.md § One answer, once).
    const headers = { 'x-fy-request-id': crypto.randomUUID() };
    return await this.#once(ferretId, () =>
      isMachineAgendaId(ferretId)
        ? this.client.call('POST /v1/machine/agenda', { body, headers })
        : this.client.call('POST /v1/ferrets/:ferretId/agenda', { params: { ferretId }, body, headers }),
    );
  }

  /** Read beside a list or after an act that is done: whatever goes wrong here is a number that is left out, never a failure of the command. */
  async openCount(ferretId: string): Promise<OpenCount | undefined> {
    if (isMachineAgendaId(ferretId)) return undefined;
    const answer = await this.client
      .call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId }, query: { count: 'open' } })
      .catch(() => undefined);
    return OpenCountSchema.safeParse(answer).data;
  }

  /** An older daemon answers with the whole board, and a read may fail: both are "not read", which the list says. */
  async openItems(ferretId: string): Promise<OpenItems | undefined> {
    const answer = await this.client
      .call('GET /v1/ferrets/:ferretId/agenda', { params: { ferretId }, query: { list: 'open' } })
      .catch(() => undefined);
    return OpenItemsSchema.safeParse(answer).data;
  }

  async readDocument(ferretId: string, id: string): Promise<AskDocumentRead> {
    this.#requireOwnBoard(ferretId);
    const answer = await this.client.call('GET /v1/ferrets/:ferretId/agenda/:id/document', {
      params: { ferretId, id },
    });
    return z.strictObject({ document: AskDocumentReadSchema, etag: z.string() }).parse(answer);
  }

  async putDocument(ferretId: string, id: string, document: AskDocument): Promise<DocumentPutResult> {
    this.#requireOwnBoard(ferretId);
    const body = AskDocumentSchema.parse(document);
    // One id per call, on every send of it: a retry after a dropped answer is the same patch (the daemon applies it once).
    const headers = { 'x-fy-request-id': crypto.randomUUID() };
    const result = await callOnce(
      () => this.client.call('PUT /v1/ferrets/:ferretId/agenda/:id', { params: { ferretId, id }, body, headers }),
      async () => (await this.readDocument(ferretId, id)).etag,
      { pause: this.pause ?? (async () => undefined) },
    );
    if (result.kind !== 'done') {
      this.said(MAY_HAVE_APPLIED_WORDS);
      return { etag: result.reconciled, changed: result.reconciled !== document.etag };
    }
    return PutAnswerSchema.parse(result.answer);
  }

  /** The document is a ferret-board act: the machine agenda is the owner's and has none. */
  #requireOwnBoard(ferretId: string): void {
    if (isMachineAgendaId(ferretId))
      throw new Error("the machine agenda has no document to patch: only a ferret's own items do");
  }

  /** A send that waits on `in_flight` under its one id, and on `outcome_unknown` reads the board the daemon names and says so. */
  async #once(ferretId: string, send: () => Promise<unknown>): Promise<AgendaListSnapshot> {
    const result = await callOnce(send, () => this.snapshot(ferretId), {
      pause: this.pause ?? (async () => undefined),
    });
    if (result.kind === 'done') return AgendaListReadSchema.parse(result.answer);
    // An answer the daemon did not keep (too big) is still a success: the board it names is the answer.
    if (result.kind === 'may-have-applied') this.said(MAY_HAVE_APPLIED_WORDS);
    return result.reconciled;
  }

  #requireMachineOwner(ferretId: string): void {
    if (isMachineAgendaId(ferretId) && this.ownFerretId !== undefined)
      throw new Error("the machine agenda is the owner's; ask them");
  }
}
