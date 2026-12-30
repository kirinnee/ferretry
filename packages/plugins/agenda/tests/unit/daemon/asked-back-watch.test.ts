import { describe, expect, test } from 'bun:test';
import type { PendingAsk } from '@ferretry/core-asks/contract/v2';
import {
  ASKED_BACK_ID_PREFIX,
  AskedBackWatch,
  BACK_AFTER_REMINDER_MS,
  NEVER_RUNS_MS,
  askedBackNudgeMessage,
  carriesQuestion,
} from '../../../daemon/lib/asked-back-watch.ts';
import { AGENDA_NUDGE_MARK, type NudgeSend } from '../../../daemon/lib/turn-nudge.ts';

const MIN = 60_000;
const START = Date.parse('2026-12-30T08:00:00.000Z');
const ASKED = new Date(START).toISOString();
const ASK: PendingAsk = { id: 'A3', title: 'Pick a size', ferret: 'f-wren', askedAt: ASKED };

/** His question as the ferret is told it (`deliveryText`, effect needs-info), accepted by the ledger at `at`. */
const told = (at: number, item = 'A3'): NudgeSend => ({
  sendId: `s-${String(at)}`,
  acceptedAt: new Date(at).toISOString(),
  message: `The owner answered ^${item} (Pick a size): needs-info\nWhat did we do last year?`,
  agenda: false,
});

function world(
  options: {
    readonly pending?: PendingAsk[];
    readonly sends?: NudgeSend[];
    readonly running?: boolean;
    readonly remind?: boolean;
  } = {},
) {
  const state = {
    now: START,
    pending: options.pending ?? [ASK],
    sends: options.sends ?? [told(START + 1_000)],
    running: options.running ?? true,
    remind: options.remind ?? true,
  };
  const back: string[] = [];
  const sent: { readonly id: string; readonly message: string }[] = [];
  const watch = new AskedBackWatch(
    {
      pending: async ferret => state.pending.filter(each => ferret === undefined || each.ferret === ferret),
      giveBack: async (item, seen) => {
        back.push(`${item}@${seen}`);
        state.pending = state.pending.filter(each => each.id !== item);
        return true;
      },
      sends: async () => state.sends,
      running: async () => state.running,
      mayRemind: async () => state.remind,
      send: async (_ferret, id, message) => void sent.push({ id, message }),
      now: () => state.now,
      failed: (subject, error) => {
        throw new Error(`${subject}: ${String(error)}`);
      },
    },
    'fy',
  );
  return { watch, state, back, sent };
}

describe('a question back, at the end of the ferret’s turns', () => {
  test('the first turn end after it was handed the question reminds the ferret once, in one line', async () => {
    const w = world();
    w.state.now = START + 30_000;
    expect(await w.watch.turnEnded('f-wren')).toBe(true);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]?.id.startsWith(`${ASKED_BACK_ID_PREFIX}f-wren-A3-`)).toBe(true);
    expect(w.sent[0]?.message.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
    expect(w.sent[0]?.message).toContain('fy agenda reply ^A3 "<your answer>"');
    expect(w.sent[0]?.message.split('\n')).toHaveLength(1);
    expect(w.back).toEqual([]);
  });

  test('turn ends before it was handed the question count for nothing, and turn ends a minute apart give nothing back', async () => {
    const early = world({ sends: [] });
    expect(await early.watch.turnEnded('f-wren')).toBe(false);
    expect([early.sent, early.back]).toEqual([[], []]);
    const quick = world();
    quick.state.now = START + 30_000;
    await quick.watch.turnEnded('f-wren');
    for (const minutes of [1, 2, 5, 9]) {
      quick.state.now = START + 30_000 + minutes * MIN;
      await quick.watch.turnEnded('f-wren');
    }
    expect([quick.sent.length, quick.back]).toEqual([1, []]);
  });

  test('the first turn end ten minutes after the reminder gives the item back, once', async () => {
    const w = world();
    w.state.now = START + 30_000;
    await w.watch.turnEnded('f-wren');
    w.state.now = START + 30_000 + BACK_AFTER_REMINDER_MS;
    expect(await w.watch.turnEnded('f-wren')).toBe(true);
    expect(w.back).toEqual([`A3@${ASKED}`]);
    expect(await w.watch.turnEnded('f-wren')).toBe(false);
    expect(w.back).toHaveLength(1);
  });

  test('with the reminder off the item still comes back, and no line is sent', async () => {
    const w = world({ remind: false });
    w.state.now = START + 30_000;
    expect(await w.watch.turnEnded('f-wren')).toBe(false);
    w.state.now = START + 30_000 + BACK_AFTER_REMINDER_MS;
    await w.watch.turnEnded('f-wren');
    expect([w.sent, w.back]).toEqual([[], [`A3@${ASKED}`]]);
  });

  test('an item the ferret answered meanwhile is no longer pending, and nothing is done for it', async () => {
    const w = world({ pending: [] });
    expect(await w.watch.turnEnded('f-wren')).toBe(false);
    expect([w.sent, w.back]).toEqual([[], []]);
  });

  test('a question asked again after the reminder is a new one: the ferret has not read it, so the clock starts over', async () => {
    const w = world();
    w.state.now = START + 30_000;
    await w.watch.turnEnded('f-wren');
    const again = new Date(START + 5 * MIN).toISOString();
    w.state.pending = [{ ...ASK, askedAt: again }];
    w.state.sends = [told(START + 1_000), told(START + 5 * MIN + 1_000)];
    w.state.now = START + 5 * MIN + 30_000;
    await w.watch.turnEnded('f-wren');
    w.state.now = START + 12 * MIN;
    await w.watch.turnEnded('f-wren');
    expect(w.back).toEqual([]);
  });
});

describe('the sweep', () => {
  test('gives an item back when the ferret never ran again within the hour after the reminder', async () => {
    const w = world();
    w.state.now = START + 30_000;
    await w.watch.turnEnded('f-wren');
    w.state.now = START + 30_000 + NEVER_RUNS_MS - 1;
    expect(await w.watch.sweep()).toBe(0);
    w.state.now = START + 30_000 + NEVER_RUNS_MS;
    expect(await w.watch.sweep()).toBe(1);
    expect(w.back).toEqual([`A3@${ASKED}`]);
  });

  test('gives back a question the ferret was never seen to read, an hour after he asked', async () => {
    const w = world({ sends: [] });
    w.state.now = START + NEVER_RUNS_MS - 1;
    expect(await w.watch.sweep()).toBe(0);
    w.state.now = START + NEVER_RUNS_MS;
    expect(await w.watch.sweep()).toBe(1);
  });

  test('never touches a ferret that is stopped: the item stands, and he can still choose', async () => {
    const w = world({ running: false });
    w.state.now = START + 5 * NEVER_RUNS_MS;
    expect(await w.watch.sweep()).toBe(0);
    expect(w.back).toEqual([]);
  });
});

describe('what the words say', () => {
  test('a send carries his question only when it is the owner’s answer of that item and is no send of Agenda’s', () => {
    expect(carriesQuestion(told(START), 'A3')).toBe(true);
    expect(carriesQuestion(told(START), 'A30')).toBe(false);
    expect(carriesQuestion({ ...told(START), agenda: true }, 'A3')).toBe(false);
    expect(
      carriesQuestion({ message: 'The owner answered ^A3 (Pick a size): chose\nsmall', agenda: false }, 'A3'),
    ).toBe(false);
  });

  test('the reminder names the items and the verb and starts with the mark', () => {
    const line = askedBackNudgeMessage([{ id: 'A3', title: 'Pick a size' }], 'fy');
    expect(line.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
    expect(line).toContain('^A3 «Pick a size»');
    expect(line).toContain('fy agenda reply ^A3');
    expect(line).toContain('it goes back to them');
  });
});
