import { describe, expect, test } from 'bun:test';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { nextId, settle, tailRig } from './support.ts';
import type { TailMirror } from '../../../tail/lib/mirror.ts';
import { type RosterItem, createTailSupervisor } from '../../../tail/lib/supervisor.ts';

const item = (ferretId: string, file = `/f/${ferretId}`, harness = 'claude-code'): RosterItem => ({
  ferretId,
  harness,
  file,
});

function rig(options: { linkAnswers?: boolean[] } = {}) {
  const log: string[] = [];
  const answers = [...(options.linkAnswers ?? [])];
  let linked = false;
  const mirror: TailMirror = {
    feed: undefined as never,
    view: () => undefined,
    link: async () => {
      log.push('link');
      linked = answers.shift() ?? true;
      return linked;
    },
    unlink: () => {
      log.push('unlink');
      linked = false;
    },
    attach: async (ferret, harness, file) => {
      log.push(`attach ${ferret} ${harness} ${file}`);
      return null;
    },
    detach: async ferret => void log.push(`detach ${ferret}`),
    registers: () => undefined,
    linked: () => linked,
    retained: () => ({ following: 0, detached: 0, parked: 0, lanes: 0 }),
  };
  let roster: RosterItem[] = [];
  const listeners = new Set<() => void>();
  const supervisor = createTailSupervisor({
    mirror,
    roster: {
      list: () => roster,
      onChange: listener => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    peer: () => ({}) as BusPeer<TailsApi>,
  });
  const change = (next: RosterItem[]): void => {
    roster = next;
    for (const listener of [...listeners]) listener();
  };
  return { log, mirror, supervisor, change, setRoster: (next: RosterItem[]) => (roster = next), listeners };
}

describe('the tail supervisor wiring', () => {
  test('when the host is up it records the desired set before reconnecting', async () => {
    const { log, supervisor, setRoster } = rig();
    setRoster([item('oak'), item('elm', '/f/elm', 'codex')]);
    supervisor.onState('up');
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/oak', 'attach elm codex /f/elm', 'link']);
  });

  test('a roster change attaches what is new or moved, detaches what is gone, and repeats nothing', async () => {
    const { log, supervisor, change, setRoster } = rig();
    setRoster([item('oak')]);
    supervisor.onState('up');
    await supervisor.settled();
    log.length = 0;
    change([item('oak'), item('elm')]);
    await supervisor.settled();
    change([item('oak', '/f/oak2'), item('elm')]);
    await supervisor.settled();
    change([item('oak', '/f/oak2')]);
    change([item('oak', '/f/oak2')]);
    await supervisor.settled();
    expect(log).toEqual(['attach elm claude-code /f/elm', 'attach oak claude-code /f/oak2', 'detach elm']);
  });

  test('a host that goes away is let go, and when it returns every ferret is told again', async () => {
    const { log, supervisor, setRoster } = rig();
    setRoster([item('oak')]);
    supervisor.onState('up');
    supervisor.onState('restarting');
    supervisor.onState('starting');
    supervisor.onState('up');
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/oak', 'link', 'unlink', 'unlink', 'link']);
  });

  test('the desired set is updated even when the host did not answer the link', async () => {
    const { log, supervisor, change, setRoster } = rig({ linkAnswers: [false] });
    setRoster([item('oak')]);
    supervisor.onState('up');
    await supervisor.settled();
    change([item('oak'), item('elm')]);
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/oak', 'link', 'attach elm claude-code /f/elm']);
  });

  test('any state but up unlinks the mirror', async () => {
    const { supervisor, log } = rig();
    supervisor.onState('up');
    await supervisor.settled();
    expect(log).toEqual(['link']);
    supervisor.onState('stopped');
    await supervisor.settled();
    expect(log).toEqual(['link', 'unlink']);
  });

  test('stop lets go of the host and of the roster', async () => {
    const { log, supervisor, listeners, setRoster } = rig();
    setRoster([item('oak')]);
    supervisor.onState('up');
    await supervisor.settled();
    supervisor.stop();
    expect(listeners.size).toBe(0);
    expect(log.at(-1)).toBe('unlink');
  });

  test('a step that throws is swallowed so the chain goes on', async () => {
    const { supervisor, log } = rig();
    const broken = createTailSupervisor({
      mirror: {
        feed: undefined as never,
        view: () => undefined,
        link: async () => {
          throw new Error('bus');
        },
        unlink: () => void log.push('unlink'),
        attach: async () => null,
        detach: async () => undefined,
        registers: () => undefined,
        linked: () => false,
        retained: () => ({ following: 0, detached: 0, parked: 0, lanes: 0 }),
      },
      roster: { list: () => [], onChange: () => () => undefined },
      peer: () => ({}) as never,
    });
    broken.onState('up');
    broken.onState('stopped');
    await broken.settled();
    expect(log).toEqual(['unlink']);
    expect(supervisor).toBeDefined();
  });
});

test('a ferret stopped while the host is down is removed before reconnect replays attachments', async () => {
  const rig = tailRig();
  let conn = await rig.connect();
  const mirror = createTailMirror({ newId: nextId, clock: rig.time });
  let wanted = [{ ferretId: 'oak', harness: 'fake', file: '/h/oak.jsonl' }];
  let changed = () => {};
  const supervisor = createTailSupervisor({
    mirror,
    roster: {
      list: () => wanted,
      onChange: listener => {
        changed = listener;
        return () => {};
      },
    },
    peer: () => conn.peer,
  });
  supervisor.onState('up');
  await supervisor.settled();
  expect(rig.files.watched.get('/h/oak.jsonl')?.size).toBe(1);
  conn.daemon.close('ended');
  supervisor.onState('restarting');
  await supervisor.settled();
  wanted = [];
  changed();
  await supervisor.settled();
  conn = await rig.connect(await rig.restart('next'));
  supervisor.onState('up');
  await supervisor.settled();
  await settle();
  expect(rig.files.watched.get('/h/oak.jsonl')?.size ?? 0).toBe(0);
  supervisor.stop();
  await rig.host.stop();
});

test('a file changed while disconnected is applied even when the surviving host resumes the ferret', async () => {
  const rig = tailRig();
  let conn = await rig.connect();
  const mirror = createTailMirror({ newId: nextId, clock: rig.time });
  let wanted = [{ ferretId: 'oak', harness: 'fake', file: '/h/oak.jsonl' }];
  let changed = () => {};
  const supervisor = createTailSupervisor({
    mirror,
    roster: {
      list: () => wanted,
      onChange: listener => {
        changed = listener;
        return () => {};
      },
    },
    peer: () => conn.peer,
  });
  rig.files.append('/h/oak.jsonl', '{"id":"first"}\n');
  supervisor.onState('up');
  await supervisor.settled();
  await settle();
  supervisor.onState('restarting');
  await supervisor.settled();
  conn.daemon.close('ended');
  wanted = [{ ferretId: 'oak', harness: 'fake', file: '/h/new.jsonl' }];
  changed();
  await supervisor.settled();
  conn = await rig.connect();
  supervisor.onState('up');
  await supervisor.settled();
  expect(rig.files.watched.get('/h/new.jsonl')?.size ?? 0).toBe(1);
  expect(rig.files.watched.get('/h/oak.jsonl')?.size ?? 0).toBe(0);
  supervisor.stop();
  await rig.host.stop();
});

test('stop fences already queued up and roster work', async () => {
  const { log, supervisor, change, setRoster } = rig();
  setRoster([item('oak')]);
  supervisor.onState('up');
  change([item('elm')]);
  supervisor.stop();
  supervisor.onState('up');
  await supervisor.settled();
  expect(log).toEqual(['unlink']);
});

test('stop during a reconcile prevents its next attachment and reconnect', async () => {
  const { log, mirror, supervisor, setRoster } = rig();
  const gate = Promise.withResolvers<void>();
  mirror.attach = async id => {
    log.push(`attach ${id}`);
    await gate.promise;
    return null;
  };
  setRoster([item('oak'), item('elm')]);
  supervisor.onState('up');
  await settle();
  supervisor.stop();
  gate.resolve();
  await supervisor.settled();
  expect(log).toEqual(['attach oak', 'unlink']);
});
