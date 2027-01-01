import type { AsksApiV2, AskFull, AskId, AskListSnapshot, AskRow } from '@ferretry/core-asks/contract/v2';
import { AskIdSchema, RAISE_KINDS } from '@ferretry/core-asks/contract/v2';
import { AgendaListReadSchema } from '@ferretry/core-asks/contract/list-read';
import { z } from 'zod';
import type { DaemonAgenda, DaemonAgendaAction, DaemonAgendaAnswer } from '../../contract/index.ts';
import { DAEMON_AGENDA_ID, DaemonAgendaSchema } from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { wireItem, wireResolved } from './board-wire.ts';

/**
 * The machine's own list as its route sends it: nobody bounds how many asks the machine raises, and {@link MAX_DETAILED} of them are read, so the
 * contract's twenty would refuse the whole list for the twenty-first.
 */
export const MachineListSchema = DaemonAgendaSchema.safeExtend({ items: AgendaListReadSchema.shape.items });
/** The same list as the answer to an act of the owner's on it. */
export const MachineAnswerSchema = z.intersection(
  MachineListSchema,
  z.object({ replayed: z.literal(true).optional() }),
);

export class MachineAgendaError extends Error {
  override readonly name = 'MachineAgendaError';
  constructor(
    readonly reason: 'invalid' | 'not-found',
    message: string,
  ) {
    super(message);
  }
}

/**
 * What this view lists and acts on: the old kinds of ask. A topic and an agenda (the Work model's two objects) are read and answered
 * through their own routes, which check a reply against its round: this view's verbs (dismiss, resolve, snooze) would skip the checks.
 */
const LISTED = [...RAISE_KINDS];

/** The most open machine asks one read details (each is one `show`): the machine's own agenda is small. */
const MAX_DETAILED = 100;
/** The most closed (answered or dismissed) machine asks one read lists: one small page. */
const MAX_RESOLVED = 50;
/** How many `show`s run at once: on the train's bridge each one reads the machine board. */
const SHOW_BATCH = 10;

async function showAll(
  asks: Pick<AsksApiV2, 'show'>,
  rows: readonly AskRow[],
): Promise<(readonly [AskRow, AskFull | undefined])[]> {
  const out: (readonly [AskRow, AskFull | undefined])[] = [];
  for (let at = 0; at < rows.length; at += SHOW_BATCH)
    out.push(
      ...(await Promise.all(rows.slice(at, at + SHOW_BATCH).map(async row => [row, await asks.show(row.id)] as const))),
    );
  return out;
}

/** The owner reads the machine's own asks (about the machine itself) and applies its four verbs through Asks. */
export class MachineAgendaView {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'ownerAction'>,
    private readonly now: () => string,
  ) {}

  async list(): Promise<DaemonAgenda> {
    // The machine's OWN asks (about the machine, raised by no ferret), asked for by scope: a busy machine's other asks never crowd one out.
    // Open ones get their own bounded walk, closed ones one small page; a cap hit is said (`truncated`), never silent.
    const open = await readRows(this.asks, { state: ['open'], in: 'machine-own', type: LISTED });
    const closed = await readRows(
      this.asks,
      { state: ['answered', 'dismissed'], in: 'machine-own', type: LISTED, limit: MAX_RESOLVED },
      1,
    );
    const openRows = open.rows.slice(0, MAX_DETAILED);
    const closedRows = closed.rows.slice(0, MAX_RESOLVED);
    const truncated = open.truncated || open.rows.length > MAX_DETAILED; // OPEN items missing; the closed list is a fixed small page (50)
    const items = (await showAll(this.asks, openRows)).map(([row, full]) => wireItem(row, full));
    const resolved = (await showAll(this.asks, closedRows)).map(([row, full]) => wireResolved(row, full));
    return {
      v: 1,
      sessionId: DAEMON_AGENDA_ID,
      items,
      resolved,
      count: items.length,
      parseErrors: 0,
      updatedAt: this.now(),
      ...(truncated ? { truncated: true as const } : {}),
    } as DaemonAgenda;
  }

  async find(id: string): Promise<AskListSnapshot['items'][number]> {
    const parsed = AskIdSchema.safeParse(id);
    const full = parsed.success ? await this.asks.show(parsed.data) : undefined;
    if (full === undefined) throw new MachineAgendaError('not-found', 'agenda item not found');
    return full.state === 'open' ? wireItem(full, full) : (wireResolved(full, full) as never);
  }

  async act(
    action: DaemonAgendaAction,
    request: { readonly id: string; readonly by: string },
  ): Promise<DaemonAgendaAnswer> {
    const id = AskIdSchema.safeParse(action.id);
    if (!id.success) throw new MachineAgendaError('invalid', 'that is not an ask id');
    const meta = { requestId: request.id as never, by: request.by };
    const ask: AskId = id.data;
    const verb =
      action.action === 'snooze'
        ? ({ action: 'snooze', ask, until: action.until } as const)
        : action.action === 'unsnooze'
          ? ({ action: 'unsnooze', ask } as const)
          : ({ action: action.action, ask, ...(action.note === undefined ? {} : { note: action.note }) } as const);
    await this.asks.ownerAction(verb, meta);
    return await this.list();
  }
}
