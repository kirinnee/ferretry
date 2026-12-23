import { describe, expect, test } from 'bun:test';
import { readPackCall } from '../../../app/lib/pack-calls.ts';
import type { ToolCall } from '../../../app/lib/shell-ports.ts';
import { ferretSummary, type Printed, printedWait, type WaitAnswer } from '../support/printed-new.ts';

/** The reader is handed what the REAL `fy wait` prints, both streams in one text, as a harness shows them. */
const finished = ferretSummary({ state: 'stopped', finishedAt: '2026-10-20T00:00:03.000Z' });
const words = { id: finished.id, state: 'stopped', finished: true, summary: 'Found **two** races:\n- a' } as const;
const read = (printed: Printed, command: string) =>
  readPackCall(
    {
      use: { name: 'Bash', input: { command } },
      result: { text: [printed.stdout, printed.stderr].filter(Boolean).join('\n'), isError: printed.exit !== 0 },
    } satisfies Pick<ToolCall, 'use' | 'result'>,
    'fy',
  )?.progress;

describe('readPackCall over what `fy wait` really prints', () => {
  test('the state and the words a helper reported, as text and as JSON', async () => {
    const answer: WaitAnswer = { ferret: finished, result: words };
    const want = { state: 'done', value: { status: 'stopped', summary: words.summary, stopped: false } } as const;
    expect(read(await printedWait(answer), `fy wait ${finished.id}`)).toEqual(want);
    expect(read(await printedWait(answer, true), `fy wait --json ${finished.id}`)).toEqual(want);
  });

  test('a done with no words, and a result the daemon could not give, still read as the state, with the note', async () => {
    const none = await printedWait({ ferret: finished, result: { ...words, summary: undefined } });
    expect(read(none, `fy wait ${finished.id}`)).toMatchObject({
      state: 'done',
      value: { status: 'stopped', note: expect.stringContaining('reported no result') },
    });
    const lost = await printedWait({ ferret: finished }, true);
    expect(read(lost, `fy wait --json ${finished.id}`)).toMatchObject({
      state: 'done',
      value: { status: 'stopped', note: expect.stringContaining('could not be read') },
    });
  });
});
