import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { terminalLine } from '../../cli/lib/terminal-line.ts';
import { settle } from '../support/world.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

function line(over: { word?: () => Promise<string>; noSocket?: true } = {}) {
  const sent: unknown[] = [];
  const shown: string[] = [];
  const timers: { ms: number; run: () => void }[] = [];
  const typed: ((bytes: Uint8Array) => void)[] = [];
  const state = { raw: false, closed: false, size: { cols: 100, rows: 30 }, over: undefined as number | undefined };
  let sized = (): void => undefined;
  let heard: PluginSocketListeners | undefined;
  void terminalLine(
    {
      client:
        over.noSocket === true
          ? {}
          : {
              socket: (_key, _params, listeners) => {
                heard = listeners;
                return {
                  send: frame =>
                    void sent.push(typeof frame === 'string' ? JSON.parse(frame) : new TextDecoder().decode(frame)),
                  close: () => undefined,
                };
              },
            },
      terminal: {
        raw: () => {
          state.raw = true;
        },
        close: () => {
          state.closed = true;
        },
        size: () => state.size,
        onSize: listener => {
          sized = listener;
        },
        onTyped: listener => void typed.push(listener),
        print: text => void shown.push(typeof text === 'string' ? text : new TextDecoder().decode(text)),
      },
      word: over.word ?? (async path => `word of ${path}`),
      after: (ms, run) => {
        const timer = { ms, run };
        timers.push(timer);
        return () => void timers.splice(timers.indexOf(timer), 1);
      },
    },
    '/words/1',
  ).then(code => {
    state.over = code;
  });
  return {
    sent,
    shown,
    state,
    timers,
    type: (text: string) => {
      for (const hear of typed) hear(bytes(text));
    },
    resize: (cols: number, rows: number) => {
      state.size = { cols, rows };
      sized();
    },
    daemon: () => heard as PluginSocketListeners,
    due: async (most: number) => {
      for (const timer of timers.splice(0))
        if (timer.ms <= most) timer.run();
        else timers.push(timer);
      await settle();
    },
  };
}

describe('the program in the pane of a live terminal', () => {
  test('shows its word, then carries keys, sizes and output; what was typed early goes after the word', async () => {
    const one = line();
    await settle();
    expect(one.state.raw).toBe(true);
    one.type('early');
    one.resize(90, 20);
    expect(one.sent).toEqual([]);
    one.daemon().onOpen?.();
    one.type('ls\r');
    one.resize(120, 40);
    one.daemon().onFrame(bytes('\u001b[31mred'));
    one.daemon().onFrame(JSON.stringify({ t: 'said', line: 'office-box, as the user deploy.' }));
    one.daemon().onFrame('no frame of ours');
    expect(one.sent).toEqual([
      { t: 'hello', word: 'word of /words/1', cols: 90, rows: 20 },
      'early',
      'ls\r',
      { t: 'size', cols: 120, rows: 40 },
    ]);
    expect(one.shown).toEqual(['\u001b[31mred', '\r\n[fy] office-box, as the user deploy.\r\n']);
  });

  test('a long paste goes in parts a frame can hold', async () => {
    const one = line();
    await settle();
    one.daemon().onOpen?.();
    one.type('x'.repeat(70_000));
    expect(one.sent.slice(1).map(part => String(part).length)).toEqual([32_768, 32_768, 4_464]);
  });

  test('its end stays to be read until a key is pressed; what was typed on its way is no such key, and nothing goes out any more', async () => {
    const one = line();
    await settle();
    one.daemon().onOpen?.();
    one.daemon().onFrame(JSON.stringify({ t: 'over', line: 'The terminal on office-box was ended.' }));
    one.daemon().onClose('this terminal is over', 1000);
    await settle();
    expect(one.shown.at(-1)).toContain('[fy] The terminal on office-box was ended.\r\n[fy] Press a key');
    const before = one.sent.length;
    one.type('x');
    await settle();
    expect(one.state.over).toBeUndefined();
    await one.due(1_000);
    one.type('q');
    await settle();
    expect(one.state.over).toBe(0);
    // Nothing of it holds the program any more: no timer and no listening.
    expect([one.state.closed, one.timers.length]).toEqual([true, 0]);
    expect(one.sent).toHaveLength(before);
  });

  test('nobody presses one: it goes by itself', async () => {
    const one = line();
    await settle();
    one.daemon().onClose('gone');
    await settle();
    expect(one.shown.at(-1)).toContain('The Ferretry daemon here ended or was updated');
    await one.due(600_000);
    expect(one.state.over).toBe(0);
  });

  test('no word, or no way to open a line: said, and no shell', async () => {
    const none = line({
      word: async () => {
        throw new Error('no such file');
      },
    });
    await settle();
    expect(none.shown.at(-1)).toContain('its word is not there');
    const old = line({ noSocket: true });
    await settle();
    expect(old.shown.at(-1)).toContain('no way to open the line');
  });
});
