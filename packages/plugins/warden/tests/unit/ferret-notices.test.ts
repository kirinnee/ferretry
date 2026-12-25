import { describe, expect, test } from 'bun:test';
import { AsksWardenAgenda, FERRET_NOTICES_MAX, NoticeEntries, ferretNoticeFields } from '../../daemon/asks.ts';
import { wardenEscalationSourceRef } from '../../daemon/lib/escalation.ts';
import { WardenStatusViewSchema } from '../../contract/wire.ts';
import { refusingFinds, wardenAsks } from '../support/asks.ts';

/**
 * The Warden's open notices about ferrets, as its status carries them: what a computer's first page says when no flag stands behind a
 * notice (a trust prompt, a ferret left dead at the revive cap). With Agenda off nothing else says them.
 */
const words = { why: 'Open its terminal and choose.', howToResolve: 'Choose there.', context: 'Seen.' };
const rig = () => {
  const { asks, store } = wardenAsks();
  return { asks, store, agenda: new AsksWardenAgenda(asks, new NoticeEntries()) };
};
const flag = wardenEscalationSourceRef('dead_monitor');

describe('the open notices about ferrets', () => {
  test('should name the ferret and hold only what is open', async () => {
    const { agenda } = rig();
    expect((await agenda.openFerretNotices()).notices).toEqual([]);
    await agenda.notice('zoe', {
      sourceRef: 'warden-dialog:d1',
      subject: 'Zoe waits for your answer in its terminal',
      ...words,
    });
    const open = (await agenda.openFerretNotices()).notices;
    expect(open).toMatchObject([{ ferret: 'zoe', title: 'Zoe waits for your answer in its terminal', why: words.why }]);
    await agenda.closeNotice('zoe', 'warden-dialog:d1');
    expect((await agenda.openFerretNotices()).notices).toEqual([]);
  });

  test('should find one whose reference did not fit a key', async () => {
    const { agenda } = rig();
    await agenda.notice('zoe', { sourceRef: `warden-dialog:${'x'.repeat(300)}`, subject: 'A long one', ...words });
    expect((await agenda.openFerretNotices()).notices.map(each => each.title)).toEqual(['A long one']);
  });

  test('should hold an escalation too, and one about several ferrets: a flag is no proof a page says it', async () => {
    const { agenda } = rig();
    await agenda.notice('zoe', { sourceRef: flag, subject: 'Zoe looks stuck', ...words });
    await agenda.notice('ada', {
      sourceRef: 'warden:ask:fleet:provider_unavailable:claude',
      subject: '3 ferrets wait for the same service',
      ...words,
    });
    expect((await agenda.openFerretNotices()).notices.map(each => each.title).sort()).toEqual([
      '3 ferrets wait for the same service',
      'Zoe looks stuck',
    ]);
  });

  test('should carry the newest twenty, say how many more there are, and bring the older ones up as those are closed', async () => {
    const { agenda } = rig();
    for (let n = 0; n < FERRET_NOTICES_MAX + 2; n += 1)
      await agenda.notice(`f${String(n)}`, {
        sourceRef: 'warden-revive-cap',
        subject: `Notice ${String(n)}`,
        ...words,
      });
    const open = await agenda.openFerretNotices();
    expect(open.notices).toHaveLength(FERRET_NOTICES_MAX);
    expect(open.more).toBe(2);
    expect(ferretNoticeFields(open).ferretNoticesMore).toBe(2);
    for (const each of open.notices) await agenda.closeNotice(each.ferret, 'warden-revive-cap');
    const rest = await agenda.openFerretNotices();
    expect(rest.notices).toHaveLength(2);
    expect(rest.more).toBe(0);
    expect(ferretNoticeFields(rest)).not.toHaveProperty('ferretNoticesMore');
  });

  test('should leave out one the owner snoozed, and keep one that rests on somebody else', async () => {
    const { asks } = rig();
    const agenda = (waiting: string) =>
      new AsksWardenAgenda(
        new Proxy(asks, {
          get: (target, property) => {
            const value = Reflect.get(target, property) as (...args: unknown[]) => Promise<{ rows: object[] }>;
            if (property !== 'find') return typeof value === 'function' ? value.bind(target) : value;
            return async (...args: unknown[]) => {
              const page = await value.apply(target, args);
              return { ...page, rows: page.rows.map(row => ({ ...row, waiting })) };
            };
          },
        }),
        new NoticeEntries(),
      );
    await agenda('owner').notice('zoe', { sourceRef: 'warden-dialog:d1', subject: 'Zoe waits', ...words });
    expect((await agenda('owner').openFerretNotices()).notices).toHaveLength(1);
    expect((await agenda('ferret').openFerretNotices()).notices).toHaveLength(1);
    expect((await agenda('snoozed').openFerretNotices()).notices).toEqual([]);
  });

  test('should throw, never say none, when Asks cannot be read', async () => {
    const { asks } = rig();
    const agenda = new AsksWardenAgenda(refusingFinds(asks), new NoticeEntries());
    await expect(agenda.openFerretNotices()).rejects.toThrow('down');
  });

  test('should be optional in the status, so "not read" is told from "none"', () => {
    expect(WardenStatusViewSchema.shape.ferretNotices.safeParse(undefined).success).toBe(true);
    expect(WardenStatusViewSchema.shape.ferretNoticesMore.safeParse(undefined).success).toBe(true);
    expect(WardenStatusViewSchema.shape.ferretNoticesMore.safeParse(3).success).toBe(true);
    expect(WardenStatusViewSchema.shape.ferretNoticesMore.safeParse(0).success).toBe(false);
  });
});
