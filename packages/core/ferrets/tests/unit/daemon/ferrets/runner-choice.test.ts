/**
 * WHICH RUNNER A NEW FERRET IS STAMPED WITH: a harness that can tell asks first (`runnerFor`, with the runtime the ferret
 * is created on); one that cannot keeps its static `runner`, or `tmux`. A bad answer never blocks a start: it stamps `tmux`
 * and says why.
 */
import { describe, expect, test } from 'bun:test';
import type { Harness, RunnerKey } from '../../../../contract/index.ts';
import { chooseRunner, noteRunnerFallback } from '../../../../daemon/lib/ferrets/runner-choice.ts';

type Partial_ = { runner?: RunnerKey; runnerFor?: (runtime: string | undefined) => Promise<RunnerKey | undefined> };
const harness = (parts: Partial_): Harness => ({ key: 'fake', ...parts }) as unknown as Harness;

describe('chooseRunner', () => {
  test('a harness with no runnerFor keeps its static runner', async () => {
    expect(await chooseRunner(harness({ runner: 'acp' }), 'work')).toEqual({ runner: 'acp' });
  });

  test('a harness with neither is tmux, and so is a harness that is not registered', async () => {
    expect(await chooseRunner(harness({}), undefined)).toEqual({ runner: 'tmux' });
    expect(await chooseRunner(undefined, 'work')).toEqual({ runner: 'tmux' });
  });

  test('runnerFor is asked with the runtime, and its answer wins over the static runner', async () => {
    const asked: (string | undefined)[] = [];
    const subject = harness({
      runner: 'tmux',
      runnerFor: async runtime => {
        asked.push(runtime);
        return 'acp';
      },
    });
    expect(await chooseRunner(subject, 'agy-work')).toEqual({ runner: 'acp' });
    expect(await chooseRunner(subject, undefined)).toEqual({ runner: 'acp' });
    expect(asked).toEqual(['agy-work', undefined]);
  });

  test('runnerFor with no opinion falls to the static runner, then tmux', async () => {
    expect(await chooseRunner(harness({ runner: 'acp', runnerFor: async () => undefined }), 'a')).toEqual({
      runner: 'acp',
    });
    expect(await chooseRunner(harness({ runnerFor: async () => undefined }), 'a')).toEqual({ runner: 'tmux' });
  });

  test('a throw stamps tmux and says the harness could not choose, never its own error text', async () => {
    const subject = harness({
      runnerFor: async () => {
        throw new Error('secret-path /home/x');
      },
    });
    const answer = await chooseRunner(subject, 'a');
    expect(answer.runner).toBe('tmux');
    expect(answer.why).toContain('could not choose');
    expect(answer.why).not.toContain('secret-path');
  });

  test('a synchronous throw is the same as a rejection', async () => {
    const subject = harness({
      runnerFor: () => {
        throw new Error('boom');
      },
    });
    expect((await chooseRunner(subject, 'a')).runner).toBe('tmux');
  });

  test('an unknown key stamps tmux and says so', async () => {
    const subject = harness({ runnerFor: async () => 'docker' as unknown as RunnerKey });
    const answer = await chooseRunner(subject, 'a');
    expect(answer.runner).toBe('tmux');
    expect(answer.why).toContain('unknown runner');
  });
});

describe('noteRunnerFallback', () => {
  test('journals the sentence when there is one, and nothing when there is not', async () => {
    const seen: string[] = [];
    await noteRunnerFallback({ runner: 'tmux', why: 'because' }, async (_type, data) => void seen.push(data.reason));
    await noteRunnerFallback({ runner: 'acp' }, async (_type, data) => void seen.push(data.reason));
    expect(seen).toEqual(['because']);
  });

  test('a journal that throws, or has no journal at all, never fails the start', async () => {
    await noteRunnerFallback({ runner: 'tmux', why: 'x' }, async () => {
      throw new Error('disk full');
    });
    await noteRunnerFallback({ runner: 'tmux', why: 'x' }, () => undefined);
  });
});
