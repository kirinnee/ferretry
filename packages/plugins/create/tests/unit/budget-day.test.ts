import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { ferretStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';

/**
 * The day Create's daily budget counts is the calendar day in the `timeZone` written in `create.yaml`, else the host's
 * own zone. Each case makes ONE real picture through the daemon at a chosen instant and reads the `day` the ledger kept,
 * so the proof is the key the budget really sums by, not a helper beside it.
 */

const PNG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** A fal that answers a price, a run and the picture, and nothing else. */
const fal = async (url: URL): Promise<Response> => {
  if (url.host === 'api.fal.ai') return Response.json({ prices: [] });
  if (url.host === 'fal.run')
    return Response.json({
      images: [{ url: 'https://v3.fal.media/files/zebra/picture.jpg', content_type: 'image/jpeg' }],
      seed: 1,
    });
  if (url.host.endsWith('fal.media'))
    return {
      ok: true,
      status: 200,
      headers: new Map<string, string>([['content-type', 'image/jpeg']]) as unknown as Headers,
      body: new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(PNG);
          controller.close();
        },
      }),
    } as unknown as Response;
  throw new Error(`the fake fal was asked for ${url.host}`);
};

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

/** The `day` the budget filed a spend under, when the call is made at `instant`. */
async function budgetDay(options: {
  readonly instant: string;
  /** `timeZone` in create.yaml; absent = the file says nothing. */
  readonly configured?: string;
  /** The machine's own zone, as the process sees it. */
  readonly host?: string;
}): Promise<string> {
  if (options.host !== undefined) process.env.TZ = options.host;
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ferretStanding(ferretId('test-ferret'))),
    fakes: {
      asks: new StubAsksV2(),
      ferrets: {
        harness: async () => ({
          deliverMedia: async (files: readonly { name: string }[]) => files.map(file => file.name),
        }),
      },
    },
    fetch: fal,
    vault: { FAL_KEY: 'fal-test-key-0123456789' },
    clock: fixedClock(options.instant),
    config: {
      'create.yaml': {
        fal: { key: '${secret:FAL_KEY}' },
        ...(options.configured === undefined ? {} : { timeZone: options.configured }),
      },
    },
  });
  const answer = await host.tool('generate_image', { prompt: 'a fox in snow' });
  expect(answer.isError).toBeUndefined();
  const lines = (host.state('create').files.get('ledger.jsonl') ?? '').split('\n').filter(line => line.trim() !== '');
  expect(lines).toHaveLength(1);
  return (JSON.parse(lines[0]!) as { day: string }).day;
}

const LA = 'America/Los_Angeles';

describe('the budget day rolls at local midnight of the configured timeZone', () => {
  test('winter (PST, UTC-8): the day turns at 08:00Z', async () => {
    expect(await budgetDay({ instant: '2026-11-27T07:59:59Z', configured: LA })).toBe('2026-11-26');
    expect(await budgetDay({ instant: '2026-11-27T08:00:00Z', configured: LA })).toBe('2026-11-27');
  });

  test('summer (PDT, UTC-7): the day turns at 07:00Z', async () => {
    expect(await budgetDay({ instant: '2026-07-15T06:59:59Z', configured: LA })).toBe('2026-07-14');
    expect(await budgetDay({ instant: '2026-07-15T07:00:00Z', configured: LA })).toBe('2026-07-15');
  });

  test('spring-forward (2026-03-08, a 23-hour day): it starts at 08:00Z and ends at 07:00Z the next day', async () => {
    expect(await budgetDay({ instant: '2026-03-08T07:59:59Z', configured: LA })).toBe('2026-03-07');
    expect(await budgetDay({ instant: '2026-03-08T08:00:00Z', configured: LA })).toBe('2026-03-08');
    // 10:00Z is the 02:00 PST jump; the day goes on past it
    expect(await budgetDay({ instant: '2026-03-08T12:00:00Z', configured: LA })).toBe('2026-03-08');
    expect(await budgetDay({ instant: '2026-03-09T06:59:59Z', configured: LA })).toBe('2026-03-08');
    expect(await budgetDay({ instant: '2026-03-09T07:00:00Z', configured: LA })).toBe('2026-03-09');
  });

  test('fall-back (2026-11-01, a 25-hour day): it starts at 07:00Z and ends at 08:00Z the next day', async () => {
    expect(await budgetDay({ instant: '2026-11-01T06:59:59Z', configured: LA })).toBe('2026-10-31');
    expect(await budgetDay({ instant: '2026-11-01T07:00:00Z', configured: LA })).toBe('2026-11-01');
    // the repeated hour (09:00Z-10:00Z is 01:00-02:00 PST) stays the same day
    expect(await budgetDay({ instant: '2026-11-01T09:30:00Z', configured: LA })).toBe('2026-11-01');
    expect(await budgetDay({ instant: '2026-11-02T07:59:59Z', configured: LA })).toBe('2026-11-01');
    expect(await budgetDay({ instant: '2026-11-02T08:00:00Z', configured: LA })).toBe('2026-11-02');
  });

  test('the configured zone wins over the host zone', async () => {
    // 16:00Z is 01:00 the next day in Tokyo but 08:00 the same day in Los Angeles
    expect(await budgetDay({ instant: '2026-11-27T16:00:00Z', configured: LA, host: 'Asia/Tokyo' })).toBe('2026-11-27');
    expect(await budgetDay({ instant: '2026-11-27T16:00:00Z', configured: 'UTC', host: 'Asia/Tokyo' })).toBe(
      '2026-11-27',
    );
  });
});

describe('with no timeZone in create.yaml the day is the host zone’s', () => {
  test('a host in Tokyo (UTC+9, no DST): the day turns at 15:00Z', async () => {
    expect(await budgetDay({ instant: '2026-11-27T14:59:59Z', host: 'Asia/Tokyo' })).toBe('2026-11-27');
    expect(await budgetDay({ instant: '2026-11-27T15:00:00Z', host: 'Asia/Tokyo' })).toBe('2026-11-28');
  });

  test('a host in Los Angeles follows DST: 08:00Z in winter, 07:00Z in summer', async () => {
    expect(await budgetDay({ instant: '2026-11-27T07:59:59Z', host: LA })).toBe('2026-11-26');
    expect(await budgetDay({ instant: '2026-11-27T08:00:00Z', host: LA })).toBe('2026-11-27');
    expect(await budgetDay({ instant: '2026-07-15T06:59:59Z', host: LA })).toBe('2026-07-14');
    expect(await budgetDay({ instant: '2026-07-15T07:00:00Z', host: LA })).toBe('2026-07-15');
  });

  test('a host on a DST boundary: fall-back day 2026-11-01 starts at 07:00Z', async () => {
    expect(await budgetDay({ instant: '2026-11-01T06:59:59Z', host: LA })).toBe('2026-10-31');
    expect(await budgetDay({ instant: '2026-11-01T07:00:00Z', host: LA })).toBe('2026-11-01');
    expect(await budgetDay({ instant: '2026-11-02T07:59:59Z', host: LA })).toBe('2026-11-01');
    expect(await budgetDay({ instant: '2026-11-02T08:00:00Z', host: LA })).toBe('2026-11-02');
  });

  test('a host on a DST boundary: spring-forward day 2026-03-08 starts at 08:00Z', async () => {
    expect(await budgetDay({ instant: '2026-03-08T07:59:59Z', host: LA })).toBe('2026-03-07');
    expect(await budgetDay({ instant: '2026-03-08T08:00:00Z', host: LA })).toBe('2026-03-08');
    expect(await budgetDay({ instant: '2026-03-09T06:59:59Z', host: LA })).toBe('2026-03-08');
    expect(await budgetDay({ instant: '2026-03-09T07:00:00Z', host: LA })).toBe('2026-03-09');
  });
});
