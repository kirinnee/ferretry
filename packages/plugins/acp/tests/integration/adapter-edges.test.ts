import { realClock } from '../support/clock.ts';
// The agent child, the process groups and the transcript files at the edges the happy path never reaches: a handle whose
// kill throws or whose pipes break, a process table that answers a platform's way, a state file that refuses a write.
// Real processes and the real adapters throughout; only the outside edge (a stream, a handle method, the state port) misbehaves.
import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildHandle, Redaction, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { ACP_HIGH_SEQ, type AcpRecord } from '../../contract/index.ts';
import { AgentChild } from '../../daemon/adapters/child.ts';
import { hostProcessGroups } from '../../daemon/adapters/process-groups.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { realStart, until, world, type World } from '../support/world.ts';

const live: ChildHandle[] = [];
const worlds: World[] = [];
afterEach(async () => {
  for (const child of live.splice(0)) child.kill('SIGKILL');
  for (const made of worlds.splice(0)) await made.done();
});

/** A real `sleep` that leads its own group, handed to the code under test the way the spawn port hands a child. */
const sleeper = (): ChildHandle => {
  const child = realStart('sleep', ['60'], { ownGroup: true } as never);
  live.push(child);
  return child;
};

const events = () => {
  const exits: (number | undefined)[] = [];
  return {
    exits,
    handlers: {
      request: () => undefined,
      notification: () => undefined,
      fault: () => undefined,
      exit: (status: number | undefined) => void exits.push(status),
    },
  };
};
const noDeadlines = { after: () => () => undefined };

describe('an agent child over a handle that misbehaves', () => {
  test('a handle whose exit promise rejects still ends the child, with no status', async () => {
    const child = sleeper();
    const seen = events();
    const agent = new AgentChild(
      { ...child, exited: Promise.reject(new Error('wait failed')) },
      seen.handlers,
      noDeadlines,
    );
    await until(() => seen.exits.length === 1);
    expect(seen.exits).toEqual([undefined]);
    expect(await agent.call('x', {}, milliseconds(10))).toEqual({ ok: false, error: { kind: 'exited' } });
  });

  test('a signal the handle cannot deliver is swallowed: the child is already gone', async () => {
    const child = sleeper();
    const seen = events();
    const agent = new AgentChild(
      {
        ...child,
        kill() {
          throw new Error('ESRCH');
        },
      },
      seen.handlers,
      noDeadlines,
    );
    expect(() => agent.kill('SIGTERM')).not.toThrow();
    expect(() => agent.sweepGroup()).not.toThrow();
  });

  test('a write into a closed stdin answers the request as exited at once, and a notification into it is dropped', async () => {
    const child = sleeper();
    const agent = new AgentChild(
      {
        ...child,
        write() {
          throw new Error('EPIPE');
        },
      },
      events().handlers,
      noDeadlines,
    );
    expect(await agent.call('x', {}, milliseconds(1_000))).toEqual({ ok: false, error: { kind: 'exited' } });
    expect(() => agent.notify('y', {})).not.toThrow();
  });

  test('a stdout that breaks leaves the ending to the exit, and a stderr that breaks keeps the bytes it had counted', async () => {
    const child = sleeper();
    const seen = events();
    const broken = (first?: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (first !== undefined) controller.enqueue(first);
        },
        pull(controller) {
          controller.error(new Error('pipe broke'));
        },
      });
    const agent = new AgentChild(
      { ...child, stdout: broken(), stderr: broken(new Uint8Array(5)) },
      seen.handlers,
      noDeadlines,
    );
    await until(() => agent.stderrBytes === 5);
    // Neither break ended the child: only its exit does.
    expect(seen.exits).toEqual([]);
    child.kill('SIGKILL');
    await until(() => seen.exits.length === 1);
    expect(seen.exits).toEqual([undefined]);
  });
});

describe('the host process groups, asked the way each platform answers', () => {
  test('macOS asks the absolute ps: a group leader has a start mark, a process that leads no group or is not there has none', async () => {
    const groups = hostProcessGroups('darwin');
    const leader = sleeper();
    const mark = await groups.startOf(leader.pid);
    expect(mark).toMatch(/^darwin:\S/u);
    expect(await groups.startOf(leader.pid)).toBe(mark);
    // A plain child of this runner shares its group, so it is not a child a runner made; a pid nobody holds makes ps fail.
    const follower = Bun.spawn(['sleep', '60'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    try {
      expect(await groups.startOf(follower.pid)).toBeUndefined();
    } finally {
      follower.kill();
    }
    expect(await groups.startOf(2 ** 22 - 3)).toBeUndefined();
  });

  test('a platform with no way to tell answers nothing, and a missing /proc entry answers nothing', async () => {
    const leader = sleeper();
    expect(await hostProcessGroups('win32').startOf(leader.pid)).toBeUndefined();
    expect(await hostProcessGroups('linux').startOf(2 ** 22 - 3)).toBeUndefined();
  });

  test('ending a group nobody leads says so instead of throwing', async () => {
    const groups = hostProcessGroups();
    expect(await groups.killGroup(2 ** 22 - 3)).toBe(false);
    const leader = sleeper();
    expect(await groups.killGroup(leader.pid)).toBe(true);
  });
});

const record = (seq: number): AcpRecord => ({
  v: 1,
  at: '2026-12-09T00:00:00Z',
  kind: 'turn',
  state: 'completed',
  stopReason: 'end_turn',
  seq,
});
const plain: Redaction = { read: async fn => await fn({ text: (value: string) => value } as never) };

describe('a transcript file whose state refuses writes', () => {
  test('a record that did not reach the file does not advance the kept high seq, and the next one that does still does', async () => {
    const made = await world();
    worlds.push(made);
    let refuse = true;
    const state = {
      ...made.state,
      append: async (...args: Parameters<StatePort['append']>) => {
        if (refuse) throw new Error('disk full');
        return await made.state.append(...args);
      },
    } as unknown as StatePort;
    const files = new TranscriptFiles(realClock, state, plain, { delaysMs: [5] });
    await files.append('f.1', [record(3)]);
    expect(await files.records('f.1', 10)).toEqual([]);
    expect(await files.highSeq('f.1')).toBe(0);
    refuse = false;
    // The record behind the failed one waits for the file's one retry (an ordinary append makes no try of its own), then both go in.
    await files.append('f.1', [record(4)]);
    await files.settled('f.1');
    expect(await files.highSeq('f.1')).toBe(4);
  });

  test('a kept high seq that cannot be written is dropped; the record is still in the file and is what a resume reads', async () => {
    const made = await world();
    worlds.push(made);
    const state = {
      ...made.state,
      update: async () => {
        throw new Error('state locked');
      },
    } as unknown as StatePort;
    const files = new TranscriptFiles(realClock, state, plain);
    await files.append('f.2', [record(7)]);
    expect(await state.read(ACP_HIGH_SEQ, 'f.2')).toEqual({ ok: true, value: undefined });
    expect(await files.highSeq('f.2')).toBe(7);
  });
});
