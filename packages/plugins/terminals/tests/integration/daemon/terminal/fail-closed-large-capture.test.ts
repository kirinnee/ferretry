import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { RedactionScope } from '@ferretry/kernel/contract';
import {
  RedactingTerminalStreamService,
  type StreamAct,
} from '../../../../daemon/adapters/terminal/redacted-stream.ts';
import {
  TerminalStreamBridge,
  type TerminalStreamScheduler,
  type TerminalStreamService,
} from '../../../../daemon/adapters/terminal/stream-bridge.ts';
import { redactCapture } from '../../../../daemon/lib/terminal/redacted-capture.ts';
import type { TerminalCapture } from '../../../../daemon/lib/terminal/redraw.ts';

/**
 * CORE-4b, fail closed: a capture over 64 KiB, read through a scope with no `cellsAsync` (so the reader falls back to
 * the synchronous `cells`, which the Vault makes throw above 64 KiB), gives no raw byte of a planted secret anywhere:
 * not in a result (there is none), the error, a log, or the viewer's stream (which closes with its fixed sentence). The
 * Vault's own throw, with a real key in the text, is the vault package's test of the same name.
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(3)}`;
const FRAGMENTS = [KEY, KEY.slice(0, 20), KEY.slice(-20)];
const holdsFragment = (text: string): boolean => FRAGMENTS.some(fragment => text.includes(fragment));

const COLUMNS = 192;
const ROWS = 400; // 76,800 cells
const capture = (): TerminalCapture => ({
  lines: Array.from({ length: ROWS }, (_, row) =>
    (row % 50 === 7 ? `token ${KEY} row ${row}` : `plain output row ${row}`).padEnd(COLUMNS, ' '),
  ),
  cols: COLUMNS,
  rows: ROWS,
  cursorX: 0,
  cursorY: 0,
  historySize: ROWS,
});

/** A scope that is the Vault's in the one way that matters here: its sync `cells` refuses above 64 KiB, saying only the size. */
const syncScope = (): RedactionScope => ({
  text: text => text,
  lines: lines => lines,
  cells: grid => {
    const size = grid.rows.reduce((sum, row) => sum + row.join('').length, 0);
    if (size > 64 * 1024) throw new Error(`${size} characters are too large for the synchronous cells; use cellsAsync`);
    return grid;
  },
});

describe('a capture over 64 KiB through the SYNC cells path fails closed', () => {
  const logged: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
      spies.push(
        spyOn(console, method).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        }),
      );
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it('redactCapture rejects with a size sentence and returns nothing', async () => {
    let result: TerminalCapture | undefined;
    let failure: unknown;
    try {
      result = await redactCapture(capture(), syncScope());
    } catch (error) {
      failure = error;
    }
    expect(result).toBeUndefined();
    expect(failure).toBeInstanceOf(Error);
    const text = `${(failure as Error).message}\n${(failure as Error).stack ?? ''}`;
    expect(text).toContain('too large');
    expect(holdsFragment(text)).toBe(false);
    expect(holdsFragment(logged.join('\n'))).toBe(false);
  });

  it('the viewer stream closes with its fixed sentence and sends no frame', async () => {
    const act: StreamAct = async (_s, _t, read, take) => {
      await take();
      return { shown: await read(syncScope()) };
    };
    const inner: TerminalStreamService = {
      write: async () => undefined,
      resize: async () => undefined,
      capture: async () => capture(),
    };
    const wrapper = new RedactingTerminalStreamService(inner, act, () => 0);
    const sent: string[] = [];
    const closed: Array<{ code: number; reason: string }> = [];
    const scheduler: TerminalStreamScheduler = { schedule: () => ({ cancel: () => undefined }) };
    const bridge = new TerminalStreamBridge(
      wrapper,
      's',
      't',
      {
        send: bytes => sent.push(new TextDecoder().decode(bytes)),
        close: (code, reason) => closed.push({ code, reason }),
      },
      scheduler,
    );

    await bridge.open();

    expect(sent).toEqual([]);
    expect(closed).toHaveLength(1);
    expect(holdsFragment(closed[0]?.reason ?? '')).toBe(false);
    expect(holdsFragment(logged.join('\n'))).toBe(false);
    const failure = await wrapper.capture('s', 't', 10).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure?.message).toContain('too large');
    expect(holdsFragment(`${failure?.message ?? ''}${failure?.stack ?? ''}`)).toBe(false);
  });
});
