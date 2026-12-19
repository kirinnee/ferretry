import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { antigravityHarness, type AntigravityChannelSource } from '../../daemon/harness.ts';
import {
  ANTIGRAVITY_PROTOCOL_EVIDENCE,
  antigravityProtocolFact,
  antigravityRunnerFor,
  HOST_LOGIN_LINKED,
} from '../../daemon/lib/channel.ts';

const offered = antigravityProtocolFact(true);
const held = antigravityProtocolFact(false);

describe('the protocol fact: what was measured, and when it is offered', () => {
  test('agy streams over ACP (agy 1.5.32: 10 chunks ~0.12 s apart on a 15-line reply) and has a pane to fall back to', () => {
    expect(offered).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      evidence: ANTIGRAVITY_PROTOCOL_EVIDENCE,
    });
    expect(ANTIGRAVITY_PROTOCOL_EVIDENCE).toContain('agy 1.5.32');
    expect(ANTIGRAVITY_PROTOCOL_EVIDENCE).toContain('10 chunks ~0.12 s apart');
  });

  test('until an ACP ferret can sign in through the host login link, the protocol is not offered and the evidence says why', () => {
    expect(held.streams).toBe(false);
    expect(held.typedRoute).toBe(true);
    expect(held.evidence).toContain(ANTIGRAVITY_PROTOCOL_EVIDENCE);
    expect(held.evidence).toContain('host login');
  });

  test('the shipped switch is off: the in-place link is not built yet, so the default stays typed', () => {
    expect(HOST_LOGIN_LINKED).toBe(false);
  });
});

describe('runnerFor follows resolveChannel, purely and at once', () => {
  test('a runtime that asks for the protocol runs on ACP, at creation, once the protocol is offered', () => {
    expect(antigravityRunnerFor('protocol', offered, true)).toBe('acp');
    expect(antigravityRunnerFor('protocol', offered, false)).toBe('acp');
  });

  test('default follows Live replies: on is ACP, off is a pane', () => {
    expect(antigravityRunnerFor(undefined, offered, true)).toBe('acp');
    expect(antigravityRunnerFor('default', offered, true)).toBe('acp');
    expect(antigravityRunnerFor('default', offered, false)).toBeUndefined();
  });

  test('typed is always a pane (undefined: the harness has no other runner to name)', () => {
    expect(antigravityRunnerFor('typed', offered, true)).toBeUndefined();
  });

  test('while the protocol is held back, every ask runs in a pane, an explicit protocol ask included', () => {
    for (const asked of [undefined, 'default', 'typed', 'protocol'] as const)
      expect(antigravityRunnerFor(asked, held, true)).toBeUndefined();
  });
});

describe("the harness: runnerFor is bounded, and its answer is the record's runner at creation", () => {
  /** A clock whose timers fire only when a test says so, and that counts the ones cancelled. */
  function fakeClock() {
    const timers: { fn: () => void; cancelled: boolean }[] = [];
    return {
      timers,
      clock: {
        after: (_delay: unknown, fn: () => void) => {
          const timer = { fn, cancelled: false };
          timers.push(timer);
          return () => {
            timer.cancelled = true;
          };
        },
      },
    };
  }
  const harnessOn = (linked: boolean, channel?: AntigravityChannelSource) => {
    const fake = fakeClock();
    const kernel = { clock: fake.clock, roots: {} } as unknown as KernelPorts;
    return {
      fake,
      harness: antigravityHarness(
        kernel,
        () => ({ permissionMode: 'skip' }),
        () => undefined,
        undefined,
        channel,
        linked,
      ),
    };
  };
  const source = (asked: RuntimeChannel | undefined, liveOn = true): AntigravityChannelSource => ({
    asked: async () => asked,
    liveOn: () => liveOn,
  });

  test('it declares the protocol fact as data, and no static runner', () => {
    const { harness } = harnessOn(true);
    expect(harness.facts.protocol).toEqual(antigravityProtocolFact(true));
    expect(harnessOn(false).harness.facts.protocol).toEqual(antigravityProtocolFact(false));
    expect(harness.runner).toBeUndefined();
  });

  test('the shipped harness holds the protocol back (HOST_LOGIN_LINKED is false): every runtime gets a pane', async () => {
    const fake = fakeClock();
    const kernel = { clock: fake.clock, roots: {} } as unknown as KernelPorts;
    const shipped = antigravityHarness(
      kernel,
      () => ({ permissionMode: 'skip' }),
      () => undefined,
      undefined,
      source('protocol'),
    );
    expect(await shipped.runnerFor?.('agy')).toBeUndefined();
  });

  test("once the protocol is offered, runnerFor is resolveChannel over the runtime's channel", async () => {
    expect(await harnessOn(true, source('protocol')).harness.runnerFor?.('agy')).toBe('acp');
    expect(await harnessOn(true, source(undefined)).harness.runnerFor?.('agy')).toBe('acp');
    expect(await harnessOn(true, source(undefined, false)).harness.runnerFor?.('agy')).toBeUndefined();
    expect(await harnessOn(true, source('typed')).harness.runnerFor?.('agy')).toBeUndefined();
  });

  test('a start that names no runtime is decided as default; with no source wired it is a pane', async () => {
    expect(await harnessOn(true, source('typed')).harness.runnerFor?.(undefined)).toBe('acp');
    expect(await harnessOn(true).harness.runnerFor?.('agy')).toBe('acp');
    expect(await harnessOn(false).harness.runnerFor?.('agy')).toBeUndefined();
  });

  test('a failed or timed-out source throws so core records its fallback explanation, and always cancels its timer', async () => {
    const failing = harnessOn(true, { asked: async () => Promise.reject(new Error('boom')), liveOn: () => true });
    await expect(failing.harness.runnerFor?.('agy')).rejects.toThrow('boom');
    expect(failing.fake.timers.map(timer => timer.cancelled)).toEqual([true]);

    const answered = harnessOn(true, source('protocol'));
    expect(await answered.harness.runnerFor?.('agy')).toBe('acp');
    expect(answered.fake.timers.map(timer => timer.cancelled)).toEqual([true]);
  });

  test('a timed-out channel read throws so core explains the pane fallback', async () => {
    const hung = harnessOn(true, { asked: () => new Promise<never>(() => undefined), liveOn: () => true });
    const answer = hung.harness.runnerFor?.('agy');
    expect(hung.fake.timers).toHaveLength(1);
    hung.fake.timers[0]?.fn();
    await expect(answer).rejects.toThrow('runtime channel');
    expect(hung.fake.timers[0]?.cancelled).toBe(true);
  });
});
