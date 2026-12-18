import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import type { KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import { readRedactor } from '../../../daemon/reading.ts';
import { TranscriptReadService } from '../../../daemon/reader/lib/reads.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4c-2 (conversation reader): the per-event scrub of a transcript page. A record is up to 64 MiB and a page up to
 * 2,000 events (D: the reader's own bounds), and every string of each event goes through the scope's sliced `textAsync`,
 * one at a time, with the event loop handed back between texts too. The scope is a stand-in that slices as the Vault's
 * does (a plugin may not import the Vault's daemon half; the Vault's slicing is measured in its own perf tier), so what is
 * measured is THIS caller's holds: its walk, and the pacing across thousands of small texts.
 */
const KEY = `sk-ant-api03-${'k7Qz'.repeat(24)}`;
const SLICE = 256 * 1024;
const mask = (s: string): string => s.split(KEY).join('[redacted:KEY]');
const slicing: RedactionScope = {
  text: mask,
  textAsync: async s => {
    if (s.length <= SLICE) return mask(s);
    const parts: string[] = [];
    for (let at = 0; at < s.length; at += SLICE) {
      parts.push(mask(s.slice(at, at + SLICE)));
      await Bun.sleep(0);
    }
    return parts.join('');
  },
  cells: g => g,
  lines: l => l,
};
const kernel = {
  redaction: { read: async <T>(fn: (scope: RedactionScope) => Promise<T>) => await fn(slicing) },
} as unknown as KernelPorts;
const CODEC = {
  tag: async (input: Uint8Array) => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
  matches: async () => true,
};
const stamped = { harness: 'claude', timestamp: '2026-02-01T09:08:07.000Z' } as const;
const words = (size: number): string => 'ordinary words '.repeat(Math.ceil(size / 15)).slice(0, size);

const serviceOf = (events: readonly TranscriptEvent[]) =>
  new TranscriptReadService(
    { tail: async () => ({ kind: 'read', events }) },
    { read: async () => ({ kind: 'unreadable' }) },
    CODEC,
    readRedactor(kernel),
  );

describe('the reader`s scrub never holds the main thread for long', () => {
  it('one 64 MiB message (the largest record) as a tail event: p99 gap under 60 ms', async () => {
    const events = [
      { ...stamped, kind: 'message', role: 'user', text: `${words(64 * 1024 * 1024)} ${KEY}` },
    ] as unknown as readonly TranscriptEvent[];
    const reads = serviceOf(events);
    await serviceOf(events.slice(0, 0)).transcriptEvents('s1', undefined);
    // BEFORE (M): the old caller asked the scope's synchronous text of the same string in one call.
    const before = await gapsOf(async () => mask((events[0] as { text: string }).text));
    let tail: Awaited<ReturnType<typeof reads.transcriptEvents>> | undefined;
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => {
      tail = await reads.transcriptEvents('s1', undefined);
    });
    expect(JSON.stringify(tail).includes(KEY)).toBe(false);
    console.log(
      `64 MiB message: before (one sync text) worst gap ${Math.max(...before.gaps).toFixed(1)} ms; after ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);

  it('a page of 2,000 tool-call events with 30 small strings each (the page bound): p99 gap under 60 ms', async () => {
    const events = Array.from({ length: 2000 }, (_, index) => ({
      ...stamped,
      kind: 'tool-call',
      role: 'assistant',
      call: {
        id: `t${index}`,
        name: 'Bash',
        input: { command: `echo ${KEY}`, lines: Array.from({ length: 30 }, (_, line) => `${words(300)} ${line}`) },
      },
    })) as unknown as readonly TranscriptEvent[];
    const reads = serviceOf(events);
    // BEFORE (M): the old redactor masked the same page with synchronous calls, one hold for the whole page.
    const oldWalk = (value: unknown): unknown =>
      typeof value === 'string'
        ? mask(value)
        : Array.isArray(value)
          ? value.map(oldWalk)
          : value !== null && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([name, each]) => [mask(name), oldWalk(each)]))
            : value;
    const before = await gapsOf(async () => oldWalk(events.map(event => (event as { call: unknown }).call)));
    // Every gap of every run is pooled (the old best-of-3 kept one number): the p99 of the pool is the verdict.
    let page: Awaited<ReturnType<typeof reads.transcriptEvents>> | undefined;
    const { gaps, total, runs } = await gapsOfRepeated(async () => {
      page = await reads.transcriptEvents('s1', 2000);
    });
    expect(page?.events).toHaveLength(2000);
    expect(JSON.stringify(page)).not.toContain(KEY);
    console.log(
      `2,000-event page: before (one sync walk, stand-in mask) worst gap ${Math.max(...before.gaps).toFixed(1)} ms; after (pooled over ${runs} runs) ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms`,
    );
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);
});
