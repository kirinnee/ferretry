import type { AsksApiV2, AskId, AskListSnapshot } from '@ferretry/core-asks/contract/v2';
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { DaemonAgendaAction, DaemonAgendaAnswer } from '../../contract/index.ts';
import { DAEMON_AGENDA_ID } from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { wireItem, wireResolved } from './board-wire.ts';

export class MachineAgendaError extends Error {
  override readonly name = 'MachineAgendaError';
  constructor(
    readonly reason: 'invalid' | 'not-found',
    message: string,
  ) {
    super(message);
  }
}

/** The most machine asks one read details (each is one `show`): the machine's own agenda is small. */
const MAX_DETAILED = 100;

/** The owner reads the machine's own asks (about the machine itself) and applies its four verbs through Asks. */
export class MachineAgendaView {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'ownerAction'>,
    private readonly now: () => string,
  ) {}

  async list(): Promise<AskListSnapshot> {
    const { rows } = await readRows(this.asks, { state: ['open', 'answered', 'dismissed'], in: 'machine' }, 2);
    const own = rows.filter(row => row.about.kind === 'machine' && row.from === undefined).slice(0, MAX_DETAILED);
    const fulls = await Promise.all(own.map(async row => [row, await this.asks.show(row.id)] as const));
    const items = fulls.filter(([row]) => row.state === 'open').map(([row, full]) => wireItem(row, full));
    const resolved = fulls.filter(([row]) => row.state !== 'open').map(([row, full]) => wireResolved(row, full));
    return {
      v: 1,
      sessionId: DAEMON_AGENDA_ID,
      items,
      resolved,
      count: items.length,
      parseErrors: 0,
      updatedAt: this.now(),
    } as AskListSnapshot;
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
