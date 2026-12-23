/** An invented answer of the pack's command tree: the tree of Calls over six ferrets, all read. Made up, never a machine's. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { type TimePackCalls, TimePackCallsSchema } from '../../../../contract/index.ts';
import { TREE } from './time-calls.ts';

export const timePackCalls = (patch: Partial<TimePackCalls> = {}): TimePackCalls =>
  TimePackCallsSchema.parse({
    v: 1,
    ferret: FerretIdSchema.parse('f-milo'),
    computedAt: '2026-12-22T12:00:00.000Z',
    live: false,
    tree: TREE,
    ferrets: { total: 6, shown: 6, read: 6, partial: 0, unread: 0, unreadable: 0, noReadings: 0 },
    meter: { state: 'on' },
    ...patch,
  });
