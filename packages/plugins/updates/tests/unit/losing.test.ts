import { describe, expect, test } from 'bun:test';
import { ferretsThatLoseTheTurn } from '../../daemon/lib/losing.ts';

/** WHICH RUNNING FERRETS A RESTART CUTS IN THE ANSWER THEY ARE WRITING: on Linux Kiro's, on a Mac every one but Claude Code's and Codex's. */
const WORKING = [
  { name: 'Mara', harness: 'kiro' },
  { name: 'Tobi', harness: 'claude-code' },
  { name: 'Ines', harness: 'codex' },
  { name: 'Odo', harness: 'opencode' },
];

describe('the ferrets a restart would cut', () => {
  test('on Linux only a Kiro ferret', () => {
    expect(ferretsThatLoseTheTurn(WORKING, 'linux')).toEqual([{ callsign: 'Mara', harness: 'kiro' }]);
  });
  test('on a Mac every ferret spoken to directly but Claude Code and Codex', () => {
    expect(ferretsThatLoseTheTurn(WORKING, 'darwin')).toEqual([
      { callsign: 'Mara', harness: 'kiro' },
      { callsign: 'Odo', harness: 'opencode' },
    ]);
  });
  test('where the computer cannot be told, the rule of Linux', () => {
    expect(ferretsThatLoseTheTurn(WORKING, undefined)).toEqual([{ callsign: 'Mara', harness: 'kiro' }]);
  });
  test('nobody working, nobody cut', () => {
    expect(ferretsThatLoseTheTurn([], 'darwin')).toEqual([]);
    expect(ferretsThatLoseTheTurn([WORKING[1] as (typeof WORKING)[number]], 'linux')).toEqual([]);
  });
});
