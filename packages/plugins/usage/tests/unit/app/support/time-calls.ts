/** An invented Calls answer for the ferret of `time-analysis.ts`: a 12-minute test run, a 3-minute build with no number, a CI wait, an MCP call. */
import { type TimeCalls, TimeCallsSchema } from '../../../../contract/index.ts';
import { FERRET } from './time-analysis.ts';

const min = (minutes: number): number => Math.round(minutes * 60_000);

const call = (patch: object) => ({
  tool: 'Bash',
  group: 'test',
  from: min(10),
  to: min(22),
  ms: min(12),
  failed: false,
  waiting: false,
  offset: 100,
  reading: { how: 'seen', cpuMs: min(40), peakBytes: 1_200_000_000, why: null },
  ...patch,
});

export const timeCalls = (patch: Partial<TimeCalls> = {}): TimeCalls =>
  TimeCallsSchema.parse({
    v: 1,
    ferret: FERRET,
    computedAt: '2026-12-20T12:00:00.000Z',
    status: 'read',
    startedAt: '2026-12-20T09:00:00.000Z',
    slowest: [
      call({
        tool: 'Bash',
        group: 'ci',
        ms: min(26),
        to: min(36),
        from: min(10),
        waiting: true,
        offset: 300,
        reading: null,
      }),
      call({}),
      call({
        group: 'build',
        ms: min(3),
        from: min(30),
        to: min(33),
        offset: 500,
        reading: { how: 'shared', cpuMs: null, peakBytes: null, why: 'other' },
      }),
      call({
        tool: 'mcp__tracker__issue_read',
        group: 'mcp',
        ms: 2_000,
        from: min(40),
        to: min(40) + 2_000,
        offset: 700,
        reading: null,
      }),
    ],
    heaviest: [call({})],
    tools: [
      {
        tool: 'Bash',
        calls: 9,
        failed: 1,
        endUnknown: 0,
        medianMs: 20_000,
        slowestMs: min(26),
        cpuMs: min(40),
        peakBytes: 1_200_000_000,
        read: 1,
        runsLeftOut: 0,
      },
      {
        tool: 'mcp__tracker__issue_read',
        calls: 3,
        failed: 0,
        endUnknown: 0,
        medianMs: 900,
        slowestMs: 2_000,
        cpuMs: null,
        peakBytes: null,
        read: 0,
        runsLeftOut: 0,
      },
    ],
    toolsTotal: 2,
    callsTotal: 12,
    meter: { state: 'on' },
    ...patch,
  });
