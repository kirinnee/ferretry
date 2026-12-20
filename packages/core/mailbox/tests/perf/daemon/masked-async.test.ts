import { describe, expect, it } from 'bun:test';
import { jsonResponse, type Redaction, type RedactionScope } from '@ferretry/kernel/contract';
import { maskedBody } from '../../../daemon/lib/masked-body.ts';
import { maskedRecords } from '../../../daemon/lib/masked-ledger.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4c-2 (mailbox): the masked body and the send tracker's ledger read are walks over text of up to the body cap
 * (48.9 MB, D: the mailbox's request body bound). The scope here is a stand-in that slices exactly as the Vault's
 * `textAsync` does (a package may not import the Vault's daemon half; the Vault's own slicing is measured in its perf
 * tier), so what is measured is THIS caller's own holds: the tree walk, JSON parse and stringify, and the pacing across many texts.
 */
const KEY = `sk-ant-api03-${'k7Qz'.repeat(24)}`;

const SLICE = 256 * 1024;
/** A scope whose `textAsync` masks a slice at a time (a key never straddles the boundary here) and takes a macrotask turn between slices. */
const slicing: RedactionScope = {
  text: s => s.split(KEY).join('[redacted:KEY]'),
  textAsync: async s => {
    if (s.length <= SLICE) return s.split(KEY).join('[redacted:KEY]');
    const parts: string[] = [];
    for (let at = 0; at < s.length; at += SLICE) {
      parts.push(
        s
          .slice(at, at + SLICE)
          .split(KEY)
          .join('[redacted:KEY]'),
      );
      await Bun.sleep(0);
    }
    return parts.join('');
  },
  cells: g => g,
  lines: l => l,
};
const redaction: Redaction = { read: async fn => await fn(slicing) };

const words = (size: number): string => 'ordinary words '.repeat(Math.ceil(size / 15)).slice(0, size);
const CAP = 48_900_000;

describe('the mailbox masking never holds the main thread for long', () => {
  it('a 48.9 MB masked body (one string): p90 gap under 60 ms', async () => {
    // The handler's own answer is built before the clock starts: only what maskedBody does with it is measured.
    const built = jsonResponse({ message: words(CAP), id: 'x' });
    const route = maskedBody(redaction, async () => built);
    await maskedBody(redaction, async () => jsonResponse({ message: 'warm' }))({} as never);
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await route({} as never));
    console.log(`48.9 MB body: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`);
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);

  // DECLARED GAP: the answer is parsed and serialised whole, and no mask can slice either call. Measured on a 32-core test
  // server at 4561f5fc9a. This case, 3 runs: p90 gap 9-18 ms, p99 56-69 ms, worst 77 ms. JSON.parse and JSON.stringify of
  // these 150,000 rows, each timed alone 15 times: p90 36 ms and 56 ms (one stringify took 142 ms). Accepted: a real sends
  // or queue page stops at 1,000 rows (MAX_SEND_PAGE), far under this. The walk between the two calls is paced; the bound
  // stays 100 ms, a guard on the walk, not the 60 ms of the row. The ~1 s slices once reported for this case (perf triage
  // row 21) did not reproduce on these servers.
  it('a 150,000-string body (many small texts): the walk is paced, p90 gap under 100 ms', async () => {
    const built = jsonResponse({
      rows: Array.from({ length: 150_000 }, (_, id) => ({ id, message: `${words(200)} ${KEY}` })),
    });
    const route = maskedBody(redaction, async () => built);
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await route({} as never));
    console.log(
      `150,000-string body: ${describeGaps(gaps, 100)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 100)).toEqual([]);
  }, 120_000);

  it('a ledger of 40 records of 1.2 MB (the tracker`s read, message and matchText): p90 gap under 60 ms', async () => {
    const records = Array.from({ length: 40 }, (_, index) => ({
      sendId: `s${index}`,
      message: `${words(1_200_000)} ${KEY}`,
      matchText: words(1_000),
    })) as never[];
    const { gaps, total, ticks, runs } = await gapsOfRepeated(async () => await maskedRecords(redaction, records));
    console.log(
      `ledger 40 x 1.2 MB: ${describeGaps(gaps, 60)}, total ${total.toFixed(0)} ms, ${ticks} ticks, ${runs} runs`,
    );
    expect(ticks).toBeGreaterThan(5);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);
});
