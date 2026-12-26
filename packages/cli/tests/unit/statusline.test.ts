import { describe, it } from 'bun:test';
import should from 'should';
import { runFy } from '../../src/lib/run.ts';
import { growingUsage, type StatuslinePorts, type StatuslineUsageRecord } from '../../src/lib/commands/statusline.ts';
import { fakeWorld } from './fakes.ts';

const CREDENTIAL = 'claude-main';
const PAYLOAD = JSON.stringify({
  model: { id: 'claude-opus-5-5' },
  rate_limits: {
    five_hour: { used_percentage: 41.5, resets_at: 1_700_010_000 },
    seven_day: { used_percentage: 12, resets_at: 1_700_400_000 },
  },
});

function harness(
  options: { stdin?: string; environment?: Record<string, string>; chainExit?: number; stdinFails?: boolean } = {},
) {
  const written: { id: string; record: StatuslineUsageRecord }[] = [];
  const chained: { command: string; stdin: string }[] = [];
  const ports: StatuslinePorts = {
    writeUsage: async (id, record) => {
      written.push({ id, record });
    },
    chain: async (command, stdin) => {
      chained.push({ command, stdin });
      return options.chainExit ?? 0;
    },
    now: () => 1_700_000_000_000,
  };
  const built = fakeWorld({ environment: options.environment ?? { FY_CREDENTIAL: CREDENTIAL } });
  const encoder = new TextEncoder();
  const world = {
    ...built.world,
    statusline: ports,
    host: {
      ...built.world.host,
      stdin: () =>
        (async function* () {
          yield encoder.encode(options.stdin ?? PAYLOAD);
          if (options.stdinFails === true) throw new Error('the pipe broke');
        })(),
    },
  };
  return { world, io: built.io, written, chained, connects: built.connects };
}

describe('fy statusline', () => {
  it('V-0446: should be a known verb that records the five-hour and weekly windows for the credential', async () => {
    const h = harness();

    const code = await runFy(['statusline'], h.world);

    should(code).equal(0);
    should(h.io.stderr()).equal('');
    should(h.written).eql([
      {
        id: CREDENTIAL,
        record: {
          version: 1,
          source: 'claude-statusline',
          at: 1_700_000_000_000,
          fiveHour: { usedPercent: 41.5, resetAt: 1_700_010_000_000 },
          weekly: { usedPercent: 12, resetAt: 1_700_400_000_000 },
        },
      },
    ]);
    should(h.connects).eql([]);
  });

  it('should run the own command after recording, with the same stdin, and exit with its code', async () => {
    const h = harness({ chainExit: 3 });

    const code = await runFy(['statusline', '--then', 'my-line --short'], h.world);

    should(code).equal(3);
    should(h.chained).eql([{ command: 'my-line --short', stdin: PAYLOAD }]);
    should(h.written.length).equal(1);
  });

  it('should record nothing and still exit 0 when the input is not JSON, has no limits or no credential is set', async () => {
    const notJson = harness({ stdin: 'not json' });
    const noLimits = harness({ stdin: JSON.stringify({ model: { id: 'x' } }) });
    const noCredential = harness({ environment: {} });

    should(await runFy(['statusline'], notJson.world)).equal(0);
    should(await runFy(['statusline'], noLimits.world)).equal(0);
    should(await runFy(['statusline'], noCredential.world)).equal(0);

    should(notJson.written).eql([]);
    should(noLimits.written).eql([]);
    should(noCredential.written).eql([]);
  });

  it('should never fail the status line when the write fails', async () => {
    const h = harness({ chainExit: 0 });
    const failing = {
      ...h.world,
      statusline: {
        ...(h.world.statusline as StatuslinePorts),
        writeUsage: async () => {
          throw new Error('disk full');
        },
      },
    };

    const code = await runFy(['statusline', '--then', 'echo mine'], failing);

    should(code).equal(0);
    should(h.chained.length).equal(1);
  });

  it('should read ISO-8601 reset times, and leave a reset time it cannot read unrecorded', async () => {
    const iso = harness({
      stdin: JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 20, resets_at: '2023-11-15T08:00:00.000Z' },
          seven_day: { used_percentage: 30, resets_at: 'next tuesday' },
        },
      }),
    });

    should(await runFy(['statusline'], iso.world)).equal(0);

    should(iso.written.length).equal(1);
    should(iso.written[0]?.record.fiveHour).eql({ usedPercent: 20, resetAt: Date.parse('2023-11-15T08:00:00.000Z') });
    should(iso.written[0]?.record.weekly?.usedPercent).equal(30);
    should(iso.written[0]?.record.weekly?.resetAt).equal(undefined);
  });

  it('should keep what it read when the input stream breaks part-way, and still record and chain it', async () => {
    const h = harness({ stdinFails: true });

    should(await runFy(['statusline', '--then', 'my-line'], h.world)).equal(0);

    should(h.chained).eql([{ command: 'my-line', stdin: PAYLOAD }]);
    should(h.written.length).equal(1);
    should(h.written[0]?.record.fiveHour?.usedPercent).equal(41.5);
  });

  it('should drop a window whose reset is more than 8 days ahead, and keep the other', async () => {
    const day = 24 * 60 * 60;
    const now = 1_700_000_000;
    const h = harness({
      stdin: JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 96, resets_at: now + 9 * day },
          seven_day: { used_percentage: 12, resets_at: now + 7 * day },
        },
      }),
    });

    should(await runFy(['statusline'], h.world)).equal(0);

    should(h.written.length).equal(1);
    should(h.written[0]?.record.fiveHour).equal(undefined);
    should(h.written[0]?.record.weekly).eql({ usedPercent: 12, resetAt: (now + 7 * day) * 1000 });
  });

  it('should record nothing when the only window has a reset more than 8 days ahead', async () => {
    const h = harness({
      stdin: JSON.stringify({
        rate_limits: { five_hour: { used_percentage: 99, resets_at: 1_700_000_000 + 30 * 24 * 60 * 60 } },
      }),
    });

    should(await runFy(['statusline'], h.world)).equal(0);

    should(h.written).eql([]);
  });
});

describe('growingUsage (inside one window usage only grows)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const stored = (
    at: number,
    five?: { usedPercent: number; resetAt: number },
    week?: { usedPercent: number; resetAt: number },
  ): StatuslineUsageRecord => ({
    version: 1,
    source: 'claude-statusline',
    at,
    ...(five === undefined ? {} : { fiveHour: five }),
    ...(week === undefined ? {} : { weekly: week }),
  });

  it('should keep the stored window when the same reset arrives with a lower percent (an idle ferret redrawing its old number)', () => {
    const kept = stored(1_000, { usedPercent: 96, resetAt: 5 * HOUR });
    const idle = stored(2_000, { usedPercent: 40, resetAt: 5 * HOUR + 20_000 });

    should(growingUsage(kept, idle)).equal(undefined);
  });

  it('should take the new window when its reset is later, and a higher percent of the same window', () => {
    const kept = stored(1_000, { usedPercent: 96, resetAt: 5 * HOUR });
    const later = stored(2_000, { usedPercent: 3, resetAt: 10 * HOUR });
    const higher = stored(2_000, { usedPercent: 97, resetAt: 5 * HOUR });

    should(growingUsage(kept, later)?.fiveHour).eql({ usedPercent: 3, resetAt: 10 * HOUR });
    should(growingUsage(kept, higher)?.fiveHour?.usedPercent).equal(97);
  });

  it('should drop a window whose reset is earlier than the stored one (an old window)', () => {
    const kept = stored(1_000, { usedPercent: 96, resetAt: 5 * HOUR });
    const old = stored(2_000, { usedPercent: 40, resetAt: 5 * HOUR - 2 * MIN });

    should(growingUsage(kept, old)).equal(undefined);
  });

  it('should decide each window on its own, and renew the time only when something was taken', () => {
    const kept = stored(1_000, { usedPercent: 96, resetAt: 5 * HOUR }, { usedPercent: 10, resetAt: 100 * HOUR });
    const mixed = stored(2_000, { usedPercent: 40, resetAt: 5 * HOUR }, { usedPercent: 12, resetAt: 100 * HOUR });

    const merged = growingUsage(kept, mixed);

    should(merged?.at).equal(2_000);
    should(merged?.fiveHour).eql({ usedPercent: 96, resetAt: 5 * HOUR });
    should(merged?.weekly).eql({ usedPercent: 12, resetAt: 100 * HOUR });
  });

  it('should take a reading as it comes when nothing is stored or the stored one is not older', () => {
    const next = stored(2_000, { usedPercent: 40, resetAt: 5 * HOUR });

    should(growingUsage(undefined, next)).equal(next);
    should(growingUsage(stored(2_000, { usedPercent: 1, resetAt: HOUR }), next)).equal(undefined);
  });
});
