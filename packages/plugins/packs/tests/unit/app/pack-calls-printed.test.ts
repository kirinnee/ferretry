import { describe, expect, test } from 'bun:test';
import { readPackCall } from '../../../app/lib/pack-calls.ts';
import type { ToolCall } from '../../../app/lib/shell-ports.ts';
import { type DaemonAnswer, ferretSummary, type Printed, printedNew } from '../support/printed-new.ts';

/**
 * What a ferret's shell hands the reader is the REAL printer's output, both streams in one text: a harness mixes stderr
 * into the same result, before or after stdout. A fixture typed from memory kept passing after `fy new` changed its words
 * (the card said "not recognised" on every start), so nothing here is typed.
 */
const tool = (command: string, text: string, isError = false): Pick<ToolCall, 'use' | 'result'> => ({
  use: { name: 'Bash', input: { command } },
  result: { text, isError },
});
const textOf = (printed: Printed, stderrFirst = false): string =>
  (stderrFirst ? [printed.stderr, printed.stdout] : [printed.stdout, printed.stderr]).filter(Boolean).join('\n');
const progress = async (answer: DaemonAnswer, command: string, json = false, stderrFirst = false) => {
  const printed = await printedNew(answer, ['do it'], json);
  const exit = printed.exit === 0 ? '' : `Exit code ${printed.exit}\n`;
  return readPackCall(
    tool(json ? `${command} --json` : command, exit + textOf(printed, stderrFirst), printed.exit !== 0),
    'fy',
  )?.progress;
};
const NEW = 'fy new --runtime claude-auto-work "do it"';
// A chat from before `--auto` was refused: it typed `--auto` and its stored answer is a started ferret.
const OLD = 'fy new --auto "do it"';

describe('readPackCall over what `fy new` really prints', () => {
  test('a started helper: its name, id and runtime from the headline, its model and effort from the model line', async () => {
    const answer = { ferret: ferretSummary({ model: 'claude-opus-5-5', effort: 'high' }) };
    const want = {
      state: 'done',
      value: {
        outcome: 'started',
        id: 'mvq1k2-7f3a',
        name: 'nadia',
        runtime: 'claude-auto-work',
        model: 'claude-opus-5-5',
        effort: 'high',
        attempts: [],
      },
    } as const;
    expect(await progress(answer, NEW)).toEqual(want);
    expect(await progress(answer, NEW, true)).toEqual(want);
    // A warning on stderr before the headline does not hide it.
    expect(await progress({ ...answer, notice: 'fast mode was not applied' }, NEW, false, true)).toEqual(want);
  });

  test('every part of the headline: runtime, login, pack, parent, and a ferret on its harness alone', async () => {
    const full = ferretSummary({ login: 'work', pack: 'pk1' });
    expect(await progress({ ferret: full }, NEW)).toMatchObject({ state: 'done', value: { id: 'mvq1k2-7f3a' } });
    const bare = ferretSummary({ runtime: undefined, parent: undefined, role: 'lead', name: 'a b.c' });
    expect(await progress({ ferret: bare }, NEW)).toMatchObject({
      state: 'done',
      value: { name: 'a b.c', runtime: 'claude-code' },
    });
  });

  test('a start still coming up, or in line, is a started helper', async () => {
    const starting = ferretSummary({ state: 'starting' });
    const queued = ferretSummary({
      state: 'starting',
      waiting: {
        condition: 'waits for a free slot, 1 ahead of it, starts by itself',
        since: '2026-10-20T00:00:01.000Z',
      },
    });
    for (const answer of [{ ferret: starting }, { ferret: queued }])
      for (const stderrFirst of [false, true])
        expect(await progress(answer, NEW, false, stderrFirst)).toMatchObject({
          state: 'done',
          value: { outcome: 'started', id: 'mvq1k2-7f3a', name: 'nadia' },
        });
  });

  test('a refusal is the message the daemon gave, as a failed start', async () => {
    expect(await progress({ refused: 'out_of_quota: claude-auto-work has used its quota' }, NEW)).toEqual({
      state: 'failed',
      reason: 'out_of_quota: claude-auto-work has used its quota',
    });
  });

  test('an old chat that typed --auto and got a started ferret still draws its card', async () => {
    const answer = { ferret: ferretSummary({ model: 'claude-opus-5-5', effort: 'high' }) };
    expect(await progress(answer, OLD)).toMatchObject({
      state: 'done',
      value: { outcome: 'started', id: 'mvq1k2-7f3a', name: 'nadia' },
    });
  });

  test('the real refusal of --auto is read as a failed start, with its own sentence', async () => {
    const printed = await printedNew({ ferret: ferretSummary() }, ['do it'], false, { auto: true });
    expect(printed.exit).toBe(1);
    expect(readPackCall(tool(OLD, `Exit code 1\n${textOf(printed)}`, true), 'fy')?.progress).toEqual({
      state: 'failed',
      reason: expect.stringContaining('fy new --auto cannot choose a model yet'),
    });
  });

  test('behind `| tail -1` only a line that names the id for sure is read', async () => {
    const last = async (answer: DaemonAnswer, json = false) => {
      const printed = await printedNew(answer, ['do it'], json);
      return readPackCall(tool(`${NEW} | tail -1`, textOf(printed).split('\n').at(-1) ?? ''), 'fy')?.progress;
    };
    const starting = ferretSummary({ state: 'starting' });
    const queued = ferretSummary({
      state: 'starting',
      waiting: {
        condition: 'waits for a free slot, 1 ahead of it, starts by itself',
        since: '2026-10-20T00:00:01.000Z',
      },
    });
    expect(await last({ ferret: starting })).toMatchObject({ state: 'done', value: { id: 'mvq1k2-7f3a' } });
    expect(await last({ ferret: queued })).toMatchObject({ state: 'done', value: { id: 'mvq1k2-7f3a' } });
    // The sentence of a start in line names the ferret but never its id: alone it is unread, never a guessed id;
    // with the lines under it (the whole note) it names both.
    const printedLines = textOf(await printedNew({ ferret: queued }, ['do it'])).split('\n');
    // (the headline above it also carries the line's words: the sentence is the one that opens with the name)
    const sentence = printedLines.find(line => line.startsWith('nadia waits for '));
    expect(readPackCall(tool(`${NEW} | grep itself`, sentence ?? ''), 'fy')?.progress).toEqual({ state: 'unread' });
    expect(readPackCall(tool(NEW, printedLines.join('\n')), 'fy')?.progress).toMatchObject({
      state: 'done',
      value: { outcome: 'started', id: 'mvq1k2-7f3a', name: 'nadia' },
    });
    // the id's own line, alone, and the sentence with that line (what `| tail -2` leaves) name both
    expect(
      readPackCall(tool(`${NEW} | tail -3`, [sentence, ...printedLines.slice(-2)].join('\n')), 'fy')?.progress,
    ).toEqual({
      state: 'done',
      value: { outcome: 'started', id: 'mvq1k2-7f3a', name: 'nadia', attempts: [] },
    });
    // A chat written before the words about the helper holds the old line, which names both: still read.
    expect(
      readPackCall(
        tool(`${NEW} | grep queued`, 'queued nadia (mvq1k2-7f3a): waiting for memory: 2 ahead of you.'),
        'fy',
      )?.progress,
    ).toEqual({ state: 'done', value: { outcome: 'started', id: 'mvq1k2-7f3a', name: 'nadia', attempts: [] } });
    // The last line of a start that is running names nobody: it stays unread, never a guessed id.
    expect(await last({ ferret: ferretSummary({ model: 'claude-opus-5-5', effort: 'high' }) })).toEqual({
      state: 'unread',
    });
    expect(await last({ ferret: ferretSummary() }, true)).toEqual({ state: 'unread' });
  });
});
