import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import daemon from '../../../daemon/index.ts';
import { maskedText, maskedTexts } from '../../../daemon/lib/masked.ts';

/**
 * CORE-4c-5: a ferret's finished summary and a table excerpt are masked through the sliced door. The stand-in Vault has both
 * doors and records which one each caller asks (the timing is `tests/perf/daemon/large-masking.test.ts`). Caps (D): a summary is a `signal done` message, 48,933,548 bytes (`core/ferrets/daemon/lib/http/body.ts`
 * MAX_REQUEST_BODY_BYTES, no schema cap at `lib/protocol/session.ts:659`); a table row 1 MiB (`lib/table.ts` PACK_TABLE_LIMITS.rowBytes).
 */
const SECRET = 'hunter2-pack-secret';
const star = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
const textOf = (size: number): string =>
  `a line of the summary ${SECRET} and its words\n`.repeat(Math.ceil(size / 45)).slice(0, size);

interface Calls {
  sync: number[];
  sliced: number[];
}

function slicedRedaction(calls: Calls): Redaction {
  const scope: RedactionScope = {
    text: text => {
      calls.sync.push(text.length);
      return star(text);
    },
    textAsync: async text => {
      calls.sliced.push(text.length);
      for (let at = 0; at < text.length; at += 16_384) {
        await new Promise(resolve => setImmediate(resolve));
      }
      return star(text);
    },
    cells: grid => grid,
    lines: lines => lines.map(star),
  };
  return { read: async fn => await fn(scope) };
}

describe('a summary and a table excerpt are masked through the sliced door', () => {
  test('masks equal the synchronous ones, and the sync door is never asked for a large text', async () => {
    const big = textOf(300_000);
    const calls: Calls = { sync: [], sliced: [] };
    const redaction = slicedRedaction(calls);
    const sync = await redaction.read(scope => scope.text(big));
    calls.sync.length = 0;
    const one = await redaction.read(async scope => await maskedText(scope, big));
    const many = await maskedTexts(redaction, [big, 'short ' + SECRET, '']);
    expect(one).toBe(sync);
    expect(one).not.toContain(SECRET);
    expect(many).toEqual([sync, `short ${'*'.repeat(SECRET.length)}`, '']);
    expect(calls.sync).toEqual([]);
    expect(calls.sliced).toEqual([300_000, 300_000, 'short '.length + SECRET.length, 0]);
  });

  test('a scope with no textAsync answers text, as it always did', async () => {
    const scope = { text: (text: string) => star(text) } as RedactionScope;
    expect(await maskedText(scope, `x ${SECRET}`)).toBe(`x ${'*'.repeat(SECRET.length)}`);
  });

  test('a redactor that fails fails the read: nothing is returned', async () => {
    const failing: Redaction = {
      read: async () => {
        throw new Error('the vault is unavailable');
      },
    };
    await expect(maskedTexts(failing, ['x'])).rejects.toThrow('the vault is unavailable');
  });

  test('the result route serves a 1 MiB summary masked, through the sliced door', async () => {
    const ferrets = new FakeFerrets();
    const lead = ferretId('lead');
    ferrets.add({ id: lead, state: 'stopped' });
    const big = textOf(1024 * 1024);
    ferrets.setSummary(lead, big);
    const calls: Calls = { sync: [], sliced: [] };
    const h = await testHost({
      plugins: [daemon],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: { ferrets },
      redaction: slicedRedaction(calls),
    });
    const response = await h.request('GET', '/v1/ferrets/lead/result');
    expect(response.status).toBe(200);
    const summary = (response.json() as { summary: string }).summary;
    expect(summary).toBe(star(big));
    expect(summary).not.toContain(SECRET);
    expect(calls.sync).toEqual([]);
    expect(calls.sliced).toEqual([1024 * 1024]);
    await h.stop();
  }, 60_000);
});
