import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LivenessSample,
  type LivenessTarget,
  type StuckVerdict,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-07-31T12:00:00.000Z');
const TICK_MS = 30_000;
const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };

/** A ferret that ran a command for three ticks and then went silent; `judge` answers the model step. */
function subject(judge?: () => StuckVerdict) {
  let now = NOW;
  let tick = 0;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async (): Promise<LivenessSample> => ({
        paneHash: 'same',
        transcriptHash: tick === 1_000 ? 'grew' : 'same',
        subprocessAlive: tick < 3,
      }),
      nowMs: () => now,
      ...(judge === undefined ? {} : { judge: async () => judge() }),
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  const until = async (last: number, nudgeSent?: { readonly at: number; readonly delivered: boolean }) => {
    for (; tick <= last; tick += 1) {
      await monitor.tick({ nudgeAllowed: true });
      if (nudgeSent !== undefined && tick === nudgeSent.at) monitor.nudgeSent('s1', 'send-1', nudgeSent.delivered);
      now += TICK_MS;
    }
  };
  return { monitor, until };
}

describe('the ladder step the monitor says for the status route', () => {
  it('should say no step for a ferret it has not looked at, and for one that is working', async () => {
    const { monitor, until } = subject();
    should(monitor.ladderStep('s1')).equal(undefined);
    await until(2);
    should(monitor.ladderStep('s1')).equal(undefined);
  });

  it('should say "checking" while the model step is unsure and nothing was nudged', async () => {
    const { monitor, until } = subject(() => 'unsure');
    await until(13);
    const step = monitor.ladderStep('s1');
    should(step?.step).equal('checking');
    should(step?.since).be.a.String();
  });

  it('should say no step when the model says the ferret is working', async () => {
    const { monitor, until } = subject(() => 'working');
    await until(13);
    should(monitor.ladderStep('s1')).equal(undefined);
  });

  it('should say "nudged" only once the nudge was DELIVERED, never for a failed or queued one', async () => {
    const queued = subject(() => 'stuck');
    await queued.until(13, { at: 10, delivered: false });
    should(queued.monitor.ladderStep('s1')).equal(undefined);

    const delivered = subject(() => 'stuck');
    await delivered.until(13, { at: 10, delivered: true });
    const step = delivered.monitor.ladderStep('s1');
    should(step?.step).equal('nudged');
    should(step?.since).be.a.String();
  });
});
