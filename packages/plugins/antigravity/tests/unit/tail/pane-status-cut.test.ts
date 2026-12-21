import { describe, expect, it } from 'bun:test';
import { RUNNER_LOOK_STATUS_BYTES, RUNNER_LOOK_STATUS_LINES } from '@ferretry/core-ferrets/contract';
import { AT, translator } from './support.ts';

/** What the turn watch hands the tail: the last lines of the masked frame, as `RunnerLook.status` holds them. */
const status = (frame: string): string => {
  const lines = frame.replaceAll('\r\n', '\n').split('\n').slice(-RUNNER_LOOK_STATUS_LINES).join('\n');
  return lines.length > RUNNER_LOOK_STATUS_BYTES ? lines.slice(-RUNNER_LOOK_STATUS_BYTES) : lines;
};
const look = (text: string) =>
  translator.translate({ input: { source: 'pane', look: text, at: AT }, cursor: undefined });

describe('Antigravity pane reading over the turn watch’s status cut', () => {
  it('reads a question panel from the last 25 lines, with scrollback above it and its footer below', () => {
    const scrollback = Array.from({ length: 60 }, (_, index) => `earlier line ${index}`);
    const panel = ['  ╭──────', '  Accept this file edit?', '  > 1. Yes', '    2. No', '  ╰──────'];
    const footer = ['', '────────', '> ', '────────', '  ? for shortcuts'];
    const screen = [...scrollback, ...panel, ...footer].join('\n');

    const cut = status(screen);
    expect(cut.split('\n')).toHaveLength(RUNNER_LOOK_STATUS_LINES);
    expect<unknown>(look(cut).registers).toEqual(look(screen).registers);
    expect<unknown>(look(cut).registers).toEqual([
      { register: 'turn', value: { state: 'waiting_approval', since: AT } },
    ]);
  });
});
