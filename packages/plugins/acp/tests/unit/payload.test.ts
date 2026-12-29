import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import type { Redaction } from '@ferretry/kernel/contract';
import { type AcpRecord, AcpRecordSchema, MAX_TOOL_PAYLOAD, type SessionUpdate } from '../../contract/index.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { PAYLOAD_BUDGET } from '../../daemon/lib/payload.ts';
import { type Scrubber, scrubber } from '../../daemon/lib/scrub.ts';
import { FRESH_VIEW, reduce } from '../../daemon/lib/session.ts';
import { realClock } from '../support/clock.ts';

const AT = '2026-12-02T00:00:00.000Z';
const END = '…[truncated]';
const VALUE = 'kv-7f3a91c25e-abcdefghijklmnop-0123456789';

const vault = (...values: readonly string[]): Redaction =>
  new FakeRedaction(new Map(values.map((value, at) => [`NAME_${at}`, value])) as never);

/** What the file holds after the fold and the writer had `value` as a tool's input and as its output. */
async function written(
  value: unknown,
  redaction: Redaction,
  scrub: Scrubber = scrubber([]),
): Promise<{ input: string | undefined; output: string | undefined; lines: readonly AcpRecord[] }> {
  const lines: AcpRecord[] = [];
  const state = { append: async (_file: unknown, line: AcpRecord) => void lines.push(line) };
  const files = new TranscriptFiles(realClock, state as never, redaction);
  const updates = [
    { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run', rawInput: value },
    { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: value },
  ] as SessionUpdate[];
  const records = updates.flatMap(update => reduce(FRESH_VIEW, { t: 'update', at: AT, update }).records);
  await files.append('a', records.map(scrub.record));
  // Whatever it holds, the file takes it.
  for (const line of lines) expect(AcpRecordSchema.safeParse(line).success).toBe(true);
  const [call, update] = lines;
  if (call?.kind !== 'tool' || update?.kind !== 'tool-update') throw new Error('not the two records of a tool');
  return { input: call.input, output: update.output, lines };
}

/** Twelve characters of a stored value in a row are never there. */
const holdsNothingOf = (text: string | undefined, value: string): void => {
  for (let at = 0; at + 12 <= value.length; at += 1) expect(text?.includes(value.slice(at, at + 12))).toBe(false);
};

describe("a tool's text as the chat's file holds it", () => {
  test('short text is itself, anything else is its JSON, nothing is nothing', async () => {
    const values: readonly [unknown, string][] = [
      ['plain words', 'plain words'],
      ['', ''],
      [7, '7'],
      [false, 'false'],
      [{ a: [1, 'x', null, { b: true, c: undefined }], d: {} }, '{"a":[1,"x",null,{"b":true}],"d":{}}'],
      [[undefined], '[null]'],
    ];
    for (const [value, text] of values)
      expect(await written(value, vault())).toMatchObject({ input: text, output: text });
    expect(await written(null, vault())).toMatchObject({ input: undefined, output: undefined });
  });

  test('a long one is as long as a record shows and says so; one just as long is whole', async () => {
    const whole = 'x'.repeat(MAX_TOOL_PAYLOAD);
    expect((await written(whole, vault())).input).toBe(whole);
    expect((await written(`${whole}y`, vault())).input).toBe(whole + END);
    expect((await written('x'.repeat(PAYLOAD_BUDGET * 3), vault())).output).toBe(whole + END);
    expect((await written({ big: 'x'.repeat(PAYLOAD_BUDGET * 3) }, vault())).output).toBe(
      `{"big":"${'x'.repeat(MAX_TOOL_PAYLOAD - 8)}${END}`,
    );
  });

  test('a stored value in long text, at every place near a border', async () => {
    for (const edge of [MAX_TOOL_PAYLOAD, PAYLOAD_BUDGET])
      for (let shift = -VALUE.length - 14; shift <= 14; shift += 1) {
        const text = `${'x'.repeat(edge + shift)}${VALUE}${'y'.repeat(50)}`;
        for (const value of [text, { text }, [['a', text], 'b']]) {
          const { input, output } = await written(value, vault(VALUE));
          expect(input).toEndWith(END);
          expect(output).toBe(input);
          holdsNothingOf(input, VALUE);
        }
      }
  });

  test('two hundred long values one after another, by either mask', async () => {
    const many = Array.from({ length: 200 }, (_, at) => `${at}-`.padEnd(500, String.fromCharCode(97 + (at % 26))));
    const text = many.join(' ');
    for (const [redaction, scrub] of [
      [vault(...many), scrubber([])],
      [vault(), scrubber(many)],
    ] as const)
      for (const value of [text, { text }, many]) {
        const { output } = await written(value, redaction, scrub);
        for (const one of many) holdsNothingOf(output, one);
      }
  });

  test('a value of digits sent as a number, and one that is itself JSON', async () => {
    const digits = '482915637042';
    const object = '{"account":"a-1","key":"k-918273645"}';
    for (const [redaction, scrub] of [
      [vault(digits, object), scrubber([])],
      [vault(), scrubber([digits, object])],
    ] as const) {
      const { input } = await written(
        { pin: Number(digits), login: JSON.parse(object), after: 'seen' },
        redaction,
        scrub,
      );
      expect(input).not.toContain(digits);
      expect(input).not.toContain('k-918273645');
      expect(input).toContain('"after":"seen"');
    }
  });

  test('the same two, at every place near the end of what a record shows', async () => {
    const digits = '482915637042';
    const object = '{"account":"a-1","key":"k-918273645"}';
    const redaction = vault(digits, object);
    for (let pad = MAX_TOOL_PAYLOAD - 70; pad < MAX_TOOL_PAYLOAD; pad += 1) {
      const front = 'x'.repeat(pad);
      expect((await written({ front, pin: Number(digits) }, redaction)).input).not.toMatch(/"pin":4/u);
      expect((await written({ front, login: JSON.parse(object) }, redaction)).input).not.toMatch(/"login":\{/u);
    }
  });

  test('a long value with a short one in it, where the kept beginning ends right behind the short one', async () => {
    const short = 'ab-12-cd';
    const front = `LONG-${'0123456789'.repeat(1_100)}${short}`;
    const long = `${front}${'z'.repeat(200)}`;
    const other = 'O'.repeat(10_000);
    const text = `${other}${'x'.repeat(PAYLOAD_BUDGET - other.length - front.length)}${long}`;
    const { input } = await written(text, vault(long, short, other));
    expect(input).toStartWith('[redacted:NAME_2]x');
    expect(input).toMatch(/x…\[truncated\]$/u);
    expect(input).not.toContain('LONG');
  });

  test('a value with a quote, a backslash or a line break in it', async () => {
    const value = 'first "line"\\ of it\nsecond line of it';
    const { input } = await written({ command: `use ${value} now` }, vault(value));
    expect(input).toBe('{"command":"use [redacted:NAME_0] now"}');
  });

  test('two names in one object that read alike afterwards both stay', async () => {
    const { input } = await written({ [VALUE]: 1, [`${VALUE}${VALUE}`]: 2, z: 3 }, vault(VALUE));
    expect(input).toContain(':1,');
    expect(input).toContain(':2,');
    expect(input).toEndWith('"z":3}');
  });

  test('a read without heldBack', async () => {
    const plain: Redaction = { read: async fn => await fn({ text: (text: string) => text } as never) };
    expect((await written('x'.repeat(PAYLOAD_BUDGET - 1), plain)).input).toBe('x'.repeat(MAX_TOOL_PAYLOAD) + END);
    expect((await written(`${'x'.repeat(PAYLOAD_BUDGET)}y`, plain)).input).toBe('x'.repeat(MAX_TOOL_PAYLOAD) + END);
  });

  test('of a very large value only the beginning is read, however it is built', async () => {
    let asked = 0;
    const counting: Redaction = {
      read: async fn =>
        await fn({
          text: (text: string) => {
            asked += text.length;
            return text;
          },
          heldBack: () => 11,
        } as never),
    };
    let deep: unknown = 'end';
    for (let at = 0; at < 5_000; at += 1) deep = [deep];
    const long = 'x'.repeat(32 * 1024);
    for (const value of [
      Array.from({ length: 5_000 }, () => long),
      Array.from({ length: 50_000 }, (_, at) => `small text ${at}`),
      Object.fromEntries(Array.from({ length: 50_000 }, (_, at) => [`name-${at}`, at])),
      Array.from({ length: 50_000 }, () => []),
      deep,
    ]) {
      asked = 0;
      const { output } = await written(value, counting);
      expect(output).toEndWith(END);
      // Each text once, its JSON once, the record around it once; and that for the input and the output.
      expect(asked).toBeLessThan(2 * 5 * PAYLOAD_BUDGET);
    }
  });

  test('a record of an older file that goes on is read without the end that could start a value; the file is not touched', async () => {
    const lines: AcpRecord[] = [];
    const state = { tail: async () => ({ records: lines }) };
    let reads = 0;
    const inner = vault(VALUE);
    const files = new TranscriptFiles(realClock, state as never, {
      read: async fn => {
        reads += 1;
        return await inner.read(fn);
      },
    });
    const front = 'x'.repeat(400);
    for (let kept = 1; kept < VALUE.length; kept += 1) {
      const text = `${front}${VALUE.slice(0, kept)}${END}`;
      lines.splice(
        0,
        lines.length,
        { v: 1, at: AT, kind: 'tool', id: 't', input: text },
        { v: 1, at: AT, kind: 'tool-update', id: 't', output: text },
        { v: 1, at: AT, kind: 'tool-update', id: 't', output: 'short' },
        { v: 1, at: AT, kind: 'user', text },
      );
      const before = JSON.stringify(lines);
      const [call, update, short, said] = await files.shown('a', 10);
      const read = front.slice(0, 400 + Math.min(0, kept - 11)) + END;
      expect(call).toEqual({ v: 1, at: AT, kind: 'tool', id: 't', input: read });
      expect(update).toEqual({ v: 1, at: AT, kind: 'tool-update', id: 't', output: read });
      expect([short, said]).toEqual(lines.slice(2));
      expect(JSON.stringify(lines)).toBe(before);
    }
    // Nothing shortened: the vault is not asked at all.
    reads = 0;
    lines.splice(0, 2);
    expect(await files.shown('a', 10)).toEqual(lines);
    expect(reads).toBe(0);
  });

  test('a mask that fails writes nothing', async () => {
    const broken: Redaction = {
      read: async () => {
        throw new Error('locked');
      },
    };
    const lines: unknown[] = [];
    const state = { append: async (_file: unknown, line: unknown) => void lines.push(line) };
    const files = new TranscriptFiles(realClock, state as never, broken, { after: () => () => undefined });
    const update = { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run', rawInput: 'x' } as SessionUpdate;
    await files.append('a', reduce(FRESH_VIEW, { t: 'update', at: AT, update }).records);
    expect(lines).toEqual([]);
  });
});
