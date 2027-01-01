/**
 * THE BROWSER'S HALF OF THE ASK ROUTES: the same core routes `fy ask` calls (`packages/cli/src/lib/commands/ask.ts`),
 * through the one guarded client, so every refusal, projection and grant is the route spine's. No store of its own.
 *
 * A read is QUIET (`quiet: true`): a page that merely opens never raises a passkey prompt. When the daemon wants the
 * step-up for a read it comes back as a refusal the view turns into the shared "Confirm it's you" button; an answer is
 * an act, so the client asks for the passkey itself and sends it again.
 */
import { isStepUpRefusal } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type AgendaActionRequest, type AgendaItem, AgendaItemSchema, callOnce } from '../../../contract/index.ts';
import { type WaitingAsk, waitingOn } from './asks-model.ts';

export type AsksClient = Pick<PluginClient, 'call' | 'subscribe'>;

const BOARD_ROUTE = 'GET /v1/ferrets/:ferretId/agenda';
const DOCUMENT_ROUTE = 'GET /v1/ferrets/:ferretId/agenda/:id/document';
const ANSWER_ROUTE = 'POST /v1/ferrets/:ferretId/agenda';
/** The live ferret list: a core route every paired caller reads. */
export const FERRETS_ROUTE = 'GET /v1/ferrets';

const FerretsSchema = z.array(
  z.looseObject({ id: z.string().min(1), name: z.string().optional() }).transform(row => ({
    id: row.id,
    name: row.name === undefined || row.name === '' ? row.id : row.name,
  })),
);

const BoardSchema = z.looseObject({ items: z.array(z.unknown()) });

/** One board, read: the asks that wait on the owner, and how many items on it this app could not read. */
export interface BoardRead {
  readonly asks: readonly WaitingAsk[];
  readonly unreadable: number;
}

/** One ferret's board. An item that does not parse is counted, never dropped without a word. */
export async function readBoard(
  client: AsksClient,
  ferret: WaitingAsk['ferret'],
  options: { readonly quiet: boolean },
): Promise<BoardRead> {
  const body = BoardSchema.parse(
    await client.call(BOARD_ROUTE, { params: { ferretId: ferret.id }, quiet: options.quiet }),
  );
  const items: AgendaItem[] = [];
  let unreadable = 0;
  for (const raw of body.items) {
    const parsed = AgendaItemSchema.safeParse(raw);
    if (parsed.success) items.push(parsed.data);
    else unreadable += 1;
  }
  return { asks: waitingOn(ferret, items), unreadable };
}

/** Every live ferret of the daemon. */
async function readFerrets(
  client: AsksClient,
  options: { readonly quiet: boolean },
): Promise<readonly WaitingAsk['ferret'][]> {
  return FerretsSchema.parse(await client.call(FERRETS_ROUTE, { quiet: options.quiet }));
}

/** One named part of a question, as it was written. */
export interface AskPart {
  readonly name: string;
  readonly body: string;
}

const PartsSchema = z.looseObject({
  document: z.looseObject({ tabs: z.array(z.looseObject({ name: z.string(), body: z.string() })) }),
});

/** The parts of one question that its line on the board does not hold. */
export async function readAskParts(client: AsksClient, ask: WaitingAsk): Promise<readonly AskPart[]> {
  const params = { ferretId: ask.ferret.id, id: ask.item.id };
  return PartsSchema.parse(await client.call(DOCUMENT_ROUTE, { params, quiet: true })).document.tabs;
}

/** How many boards are read at once. */
const READ_WIDTH = 8;

/** The asks waiting on the owner across every live ferret, and what could not be read. */
export interface AllBoards {
  readonly asks: readonly WaitingAsk[];
  readonly unread: readonly string[];
}

export async function readEveryBoard(client: AsksClient, options: { readonly quiet: boolean }): Promise<AllBoards> {
  const ferrets = await readFerrets(client, options);
  const asks: WaitingAsk[] = [];
  const unread: string[] = [];
  for (let start = 0; start < ferrets.length; start += READ_WIDTH) {
    const reads = await Promise.allSettled(
      ferrets.slice(start, start + READ_WIDTH).map(ferret => readBoard(client, ferret, options)),
    );
    reads.forEach((read, index) => {
      const ferret = ferrets[start + index];
      if (ferret === undefined) return;
      if (read.status === 'rejected') {
        // A step-up refusal is the whole page's to handle: it is the one thing the owner can fix by confirming.
        if (isStepUpRefusal(read.reason)) throw read.reason;
        unread.push(`${ferret.name}: ${reasonOf(read.reason)}`);
        return;
      }
      asks.push(...read.value.asks);
      if (read.value.unreadable > 0)
        unread.push(`${ferret.name}: ${String(read.value.unreadable)} items this app cannot read`);
    });
  }
  return { asks, unread };
}

/**
 * Answer one ask. A refusal rejects with the daemon's own sentence. ONE id for every send of it (docs/agenda.md § One answer,
 * once): a `409 in_flight` waits and sends the same id again; a `409 outcome_unknown` reads the board (the route's
 * reconcile read) and resolves `'may-have-applied'` — the caller shows the board it read, never a refusal and never a new id.
 */
export async function answerAsk(
  client: AsksClient,
  ferretId: string,
  body: AgendaActionRequest,
): Promise<'applied' | 'may-have-applied'> {
  const headers = { 'x-fy-request-id': crypto.randomUUID() };
  const result = await callOnce(
    () => client.call(ANSWER_ROUTE, { params: { ferretId }, body, headers }),
    () => client.call(BOARD_ROUTE, { params: { ferretId } }),
    { pause: ms => new Promise<void>(resolve => setTimeout(resolve, ms)) },
  );
  return result.kind === 'may-have-applied' ? 'may-have-applied' : 'applied';
}

/** What a read says when the machine's answer does not fit what this app reads (an older or newer machine): never the checker's own words. */
export const UNFIT_ANSWER = 'Update this computer or try again.';

/** What a failed ANSWER says when the machine's reply does not fit: the answer may have been taken, so it never says "try again". */
const UNFIT_REPLY = 'The answer may have gone through. Look again before you send it twice.';

/** A read that failed in the app's own checker (an answer of another shape), whatever the checker calls itself. */
const unfit = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'ZodError' || Array.isArray((error as { issues?: unknown }).issues));

/** The sentence a failure reads as: a machine's sentence as it came, and for an answer that does not fit one plain sentence, never raw code. */
export const reasonOf = (error: unknown): string =>
  unfit(error) ? UNFIT_ANSWER : error instanceof Error ? error.message : String(error);

/** The sentence a failed ANSWER reads as: as {@link reasonOf}, except that a reply that does not fit says the answer may have gone through. */
export const answerReasonOf = (error: unknown): string => (unfit(error) ? UNFIT_REPLY : reasonOf(error));
