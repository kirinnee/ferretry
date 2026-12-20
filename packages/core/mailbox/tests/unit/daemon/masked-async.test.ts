import { describe, expect, it } from 'bun:test';
import { jsonResponse, type Redaction, type RedactionScope } from '@ferretry/kernel/contract';
import { maskedBody } from '../../../daemon/lib/masked-body.ts';
import { pacedMask } from '../../../daemon/lib/paced-mask.ts';
import { maskedRecords, recordMaskedAs } from '../../../daemon/lib/masked-ledger.ts';
import { sendFailureNotice, type LedgerRecord } from '../../../contract/index.ts';

/**
 * CORE-4c-2: the masked body and the send tracker's ledger masking go through the scope's sliced `textAsync`. The
 * answer is the answer the synchronous `scope.text` gave (the references below are the old code, verbatim), and a
 * scope that throws leaves nothing unmasked behind.
 */
const SECRET = 'sk-ant-api03-planted-7Qz-secret-value';
const mask = (text: string): string => text.split(SECRET).join('[redacted:KEY]');

/** A scope with both masks: `text` must never be asked when `textAsync` exists. */
const scopeOf = (asked: { sync: number; async: number }): RedactionScope => ({
  text: s => {
    asked.sync += 1;
    return mask(s);
  },
  textAsync: async s => {
    asked.async += 1;
    return mask(s);
  },
  cells: g => g,
  lines: l => l,
});
const redactionOf = (scope: RedactionScope): Redaction => ({ read: async fn => await fn(scope) });

const VERBATIM = new Set(['base64', 'sha256']);
/** The old synchronous walk of `maskedBody`, kept here as the reference. */
const oldMasked = (value: unknown, key?: string): unknown => {
  if (typeof value === 'string') return key !== undefined && VERBATIM.has(key) ? value : mask(value);
  if (Array.isArray(value)) return value.map(item => oldMasked(item));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, oldMasked(each, name)]));
  return value;
};

const answer = {
  messages: [
    { id: 'a', message: `use ${SECRET} now`, base64: SECRET, sha256: SECRET, nested: [`x ${SECRET}`, 3, null] },
    { id: 'b', message: 'clean', draft: { first: SECRET } },
  ],
  count: 2,
};

describe('maskedBody through textAsync', () => {
  it('answers exactly what the synchronous walk answered, and asks only textAsync', async () => {
    const asked = { sync: 0, async: 0 };
    const route = maskedBody(redactionOf(scopeOf(asked)), async () => jsonResponse(answer));
    const response = await route({} as never);
    expect(JSON.parse(response.body)).toEqual(oldMasked(answer) as never);
    expect(JSON.parse(response.body).messages[0].base64).toBe(SECRET);
    expect(asked.sync).toBe(0);
    expect(asked.async).toBeGreaterThan(5);
  });

  it('uses the scope`s own text when it has no textAsync (a provider without the optimization)', async () => {
    const { textAsync: _unused, ...plain } = scopeOf({ sync: 0, async: 0 });
    const route = maskedBody(redactionOf(plain), async () => jsonResponse(answer));
    expect(JSON.parse((await route({} as never)).body)).toEqual(oldMasked(answer) as never);
  });

  it('fails closed: a mask that throws part-way answers nothing, and no body is built from the raw text', async () => {
    let calls = 0;
    const failing: RedactionScope = {
      ...scopeOf({ sync: 0, async: 0 }),
      textAsync: async s => {
        calls += 1;
        if (calls === 3) throw new Error('the vault stopped');
        return mask(s);
      },
    };
    const route = maskedBody(redactionOf(failing), async () => jsonResponse(answer));
    const outcome = await route({} as never).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    expect('error' in outcome).toBe(true);
    expect('value' in outcome).toBe(false);
  });
});

describe('the send tracker`s masked ledger through textAsync', () => {
  it('masks a complete long return before bounding it, even when a secret crosses the 2,000-character cut', async () => {
    const raw: LedgerRecord = {
      sendId: 'long',
      acceptedAt: '2026-12-20T00:00:00Z',
      acceptedTurn: 1,
      path: 'direct',
      fate: 'timed_out',
      messageComplete: true,
      message: 'x'.repeat(1988) + SECRET + 'z'.repeat(512 * 1024),
    };
    const [masked] = await maskedRecords(redactionOf(scopeOf({ sync: 0, async: 0 })), [raw]);
    const notice = sendFailureNotice('hadi', masked!, 'fy');
    expect(notice).not.toContain(SECRET.slice(0, 12));
    expect(notice).toContain('[redacted:');
    expect(notice).toContain('Shortened to 2,000 characters');
    expect(notice.length).toBeLessThan(2_500);
  });

  it('finds an older row by its masked message when no matchText was stored', async () => {
    const legacy = { message: `use ${SECRET}` };
    const redaction = redactionOf(scopeOf({ sync: 0, async: 0 }));
    expect(await recordMaskedAs(redaction, [legacy], 'use [redacted:KEY]')).toBe(legacy);
  });
  const records = [
    { sendId: 's1', message: `please use ${SECRET}`, matchText: `use ${SECRET}` },
    { sendId: 's2', message: 'clean words', matchText: undefined },
    { sendId: 's3', message: `again ${SECRET}`, matchText: 'clean' },
  ] as never[];

  it('masks message and matchText exactly as the synchronous map did', async () => {
    const asked = { sync: 0, async: 0 };
    const masked = (await maskedRecords(redactionOf(scopeOf(asked)), records)) as unknown as Record<string, unknown>[];
    const old = (records as unknown as Record<string, string | undefined>[]).map(record => ({
      ...record,
      message: mask(record.message as string),
      ...(record.matchText === undefined ? {} : { matchText: mask(record.matchText) }),
    }));
    expect(masked).toEqual(old);
    expect(asked.sync).toBe(0);
    expect(JSON.stringify(masked)).not.toContain(SECRET);
  });

  it('finds the record whose masked matchText is what the tracker holds (the first), and none otherwise', async () => {
    const redaction = redactionOf(scopeOf({ sync: 0, async: 0 }));
    expect(await recordMaskedAs(redaction, records, 'use [redacted:KEY]')).toBe(records[0]);
    expect(await recordMaskedAs(redaction, records, 'clean')).toBe(records[2]);
    expect(await recordMaskedAs(redaction, records, 'nothing like it')).toBeUndefined();
  });

  it('fails closed: a mask that throws rejects, and nothing is returned', async () => {
    const failing: RedactionScope = {
      ...scopeOf({ sync: 0, async: 0 }),
      textAsync: async () => {
        throw new Error('the vault stopped');
      },
    };
    await expect(maskedRecords(redactionOf(failing), records)).rejects.toThrow('the vault stopped');
    await expect(recordMaskedAs(redactionOf(failing), records, 'x')).rejects.toThrow('the vault stopped');
  });
});

describe('the paced mask hands the event loop a turn on a long walk', () => {
  it('a walk that has held the thread past its slice yields a macrotask before the next text, and still answers every text', async () => {
    const scope: RedactionScope = {
      ...scopeOf({ sync: 0, async: 0 }),
      textAsync: async s => {
        Bun.sleepSync(10); // a masked text that took longer than the slice
        return mask(s);
      },
    };
    const text = pacedMask(scope);
    let turned = false;
    setTimeout(() => {
      turned = true;
    }, 0);
    expect(await text(`a ${SECRET}`)).toBe('a [redacted:KEY]');
    expect(turned).toBe(false);
    expect(await text('b')).toBe('b');
    expect(turned).toBe(true);
  });
});
