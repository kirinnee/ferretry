import { clipAtWord, MAX_AGENDA_DETAIL_LENGTH } from './protocol.ts';
import type { MachineAgendaPort, MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import { rowName, waitingRow } from './stuck-rows.ts';

/** The ref of the one machine item every ferret whose inbox is stuck is listed on. */
export const INBOX_STUCK_REF = 'warden:inbox-stuck';

const MAX_LISTED = 12;

/** One ferret on the notice: its name, the line about it, and since when. */
export interface StuckInboxNotice {
  readonly sessionId: string;
  readonly title: string;
  readonly line: string;
  readonly since: string;
}

/**
 * The ferrets whose messages wait in Ferretry's own queue far past due, as ONE machine item (docs/agenda.md
 * § The machine agenda; `inbox-stuck.ts`). A ferret joins when the Warden's safe re-check did not move its
 * queue, and leaves when its queue is no longer stuck; the item closes when the list is empty.
 */
export class StuckInboxList {
  private readonly queue = new SerialQueue();

  constructor(
    private readonly store: MachineMembersStore,
    private readonly machine: MachineAgendaPort,
    private readonly nowIso: () => string,
  ) {}

  add(notice: StuckInboxNotice): Promise<void> {
    return this.queue.run(async () => {
      const held = await this.store.read();
      await this.store.write({ ...held, [notice.sessionId]: [notice.title, notice.line, notice.since] });
      await this.refresh();
    });
  }

  remove(sessionId: string): Promise<void> {
    return this.queue.run(async () => {
      const held = await this.store.read();
      if (held[sessionId] === undefined) return;
      const { [sessionId]: _gone, ...rest } = held;
      await this.store.write(rest);
      await this.refresh();
    });
  }

  private async refresh(): Promise<void> {
    const held = await this.store.read();
    const ids = Object.keys(held).sort();
    if (ids.length === 0) {
      await this.machine.resolve(INBOX_STUCK_REF, 'No ferret’s messages are flagged stuck any more.');
      return;
    }
    const rows = ids.slice(0, MAX_LISTED).map(id => `- ${waitingRow(held[id]?.[0] ?? id, held[id]?.[1] ?? id)}`);
    const more = ids.length > MAX_LISTED ? [`…and ${ids.length - MAX_LISTED} more.`] : [];
    const since = ids.map(id => held[id]?.[2] ?? '').sort()[0] ?? this.nowIso();
    const only = held[ids[0] ?? ''];
    const who = rowName(only?.[0] ?? ids[0] ?? '');
    await this.machine.raiseOrUpdate(
      INBOX_STUCK_REF,
      {
        title: ids.length === 1 ? `${who}’s messages are stuck` : `${ids.length} ferrets have stuck messages`,
        subject:
          ids.length === 1
            ? 'Its messages were due long ago and have not arrived.'
            : 'Each has messages that were due long ago and have not arrived.',
        why:
          ids.length === 1
            ? `Messages for ${who} were due long ago and have not arrived. Have a look at it.`
            : `Messages for ${ids.length} ferrets were due long ago and have not arrived. Have a look at each.`,
        premise: 'Read from each ferret’s message queue and its send ledger.',
        context: clipAtWord(
          [
            'Ferretry checked each one safely and the messages still did not move.',
            'Nothing is resent or deleted for you.',
            'A ferret leaves this list once its messages move again.',
            'A report is on the Warden page.',
            ...rows,
            ...more,
          ].join('\n'),
          MAX_AGENDA_DETAIL_LENGTH,
        ),
        howToResolve:
          'Open the ferret: a draft in its box that is a person’s can be sent or cleared there, a dialog needs answering, and a message held for a revive needs the ferret revived. Restarting Ferretry also checks every send again.',
        waitingSince: since,
        notice: true,
        kind: 'info',
      },
      ids,
    );
  }
}
