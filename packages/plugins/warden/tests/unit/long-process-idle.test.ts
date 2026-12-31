import { describe, expect, it } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { livenessHost } from './parity/liveness-host.ts';

/**
 * A command Claude Code left running in the background while the ferret went to "your turn": the long-process look must still see
 * it (the ferret's status is `running` either way; `idle` is only its turn), and a walk must be able to read what the look read.
 */
const LEAD = ferretId('lead1');
const UNITS_IN_50_MINUTES = 100;

const sleeping = (): LivenessSample => ({
  pane: 'Running… (1 shell still running)',
  paneHash: 'same',
  subprocessAlive: true,
  subprocessKey: 'pid:600',
  subprocessName: 'sleep',
  treeCpuMs: 1_000,
});
const building = (unit: number): LivenessSample => ({ ...sleeping(), subprocessName: 'cargo', treeCpuMs: unit * 400 });

const run = async (options: Parameters<typeof livenessHost>[0], units = UNITS_IN_50_MINUTES) => {
  const host = livenessHost(options);
  const disarm = host.arm();
  await host.ticks(units);
  disarm();
  return host;
};
const told = async (host: Awaited<ReturnType<typeof run>>): Promise<readonly string[]> =>
  (await host.conversation.sends(LEAD)).sends.map(send => JSON.stringify(send));

describe('the long-process look at a ferret at "your turn" with a command still running', () => {
  it('a dead command left in the background after the turn ended: its lead is told once, after two looks', async () => {
    const host = await run({ state: 'idle', lead: true, sample: sleeping });
    const words = await told(host);
    expect(words.length).toBe(1);
    expect(words[0]).toContain('looks broken');
  });
  it('the same command while the ferret is mid-turn is told the same (the state is no difference)', async () => {
    const host = await run({ state: 'working', lead: true, sample: sleeping });
    expect((await told(host)).length).toBe(1);
  });
  it('a lead the owner chats with is told the same, once, by an ordinary message', async () => {
    const host = await run({ state: 'idle', lead: 'interactive', sample: sleeping });
    const words = await told(host);
    expect(words.length).toBe(1);
    expect(words[0]).toContain('looks broken');
  });
  it('a real quiet build left in the background says nothing', async () => {
    const host = await run({ state: 'idle', lead: true, sample: building });
    expect(await told(host)).toEqual([]);
  });
});

describe('what a walk can read', () => {
  const lines = (host: Awaited<ReturnType<typeof run>>, what: string) => host.logged.filter(line => line === what);
  it('every look taken and the word, with its outcome, are in the journal', async () => {
    const host = await run({ state: 'working', lead: true, sample: sleeping });
    expect(lines(host, 'warden: long-process look').length).toBeGreaterThanOrEqual(2);
    // The word is one message however often it is tried (same send id); each try leaves its own line.
    expect(lines(host, 'warden: long-process word').length).toBeGreaterThanOrEqual(1);
    expect((await told(host)).length).toBe(1);
  });
  it('a word that has no live lead to go to still leaves its line, so the silence is explained', async () => {
    const host = await run({ state: 'working', sample: sleeping });
    expect(lines(host, 'warden: long-process word').length).toBe(1);
    expect(await told(host)).toEqual([]);
  });
  it('a tick that only waited writes no line', async () => {
    const host = await run({ state: 'working', lead: true, sample: sleeping }, 20);
    expect(lines(host, 'warden: long-process look')).toEqual([]);
  });
});
