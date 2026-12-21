import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';
import type { TailMirror } from '../../../tail/lib/mirror.ts';
import { type RosterItem, SETTLE_WAIT_MS, createTailSupervisor } from '../../../tail/lib/supervisor.ts';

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
    fence: async () => undefined,
    page: undefined as never,
    after: undefined as never,
    around: undefined as never,
    search: undefined as never,
    record: undefined as never,
    link: async () => {
      log.push('link');
      linked = answers.shift() ?? true;
      return linked;
    },
    unlink: () => {
      log.push('unlink');
      linked = false;
    },
    attach: async (ferret, harness, file, more) => {
      log.push(`attach ${ferret} ${harness} ${file}${more?.unsettled === true ? ' unsettled' : ''}`);
      return null;
    },
    detach: async ferret => void log.push(`detach ${ferret}`),
    registers: () => undefined,
    linked: () => linked,
    retained: () => ({ following: 0, detached: 0, parked: 0, lanes: 0 }),
  };
  let roster: RosterItem[] = [];
  const listeners = new Set<() => void>();
  const clock = fixedClock();
  const supervisor = createTailSupervisor({
    clock,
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
  return { log, mirror, supervisor, clock, change, setRoster: (next: RosterItem[]) => (roster = next), listeners };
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

  test('a ferret whose file moves is attached to the new one only after the old file is said to be written to its end', async () => {
    const { log, supervisor, change, setRoster } = rig();
    const old = Promise.withResolvers<void>();
    setRoster([{ ...item('oak', '/f/old'), settled: () => old.promise }]);
    supervisor.onState('up');
    await supervisor.settled();
    log.length = 0;
    change([item('oak', '/f/new')]);
    await settle();
    expect(log).toEqual([]);
    old.resolve();
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/new']);
  });

  test('an old file that is never said to be written to its end holds the switch for a bound, then the attach says so', async () => {
    const { log, supervisor, clock, change, setRoster } = rig();
    setRoster([{ ...item('oak', '/f/old'), settled: () => new Promise<void>(() => undefined) }]);
    supervisor.onState('up');
    await supervisor.settled();
    log.length = 0;
    change([item('oak', '/f/new')]);
    await settle();
    expect(log).toEqual([]);
    await clock.advance(SETTLE_WAIT_MS);
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/new unsettled']);
  });

  test('an old file whose end cannot be read is switched away from at once, the attach saying it is unsettled', async () => {
    const { log, supervisor, change, setRoster } = rig();
    setRoster([{ ...item('oak', '/f/old'), settled: () => Promise.reject(new Error('unreadable')) }]);
    supervisor.onState('up');
    await supervisor.settled();
    log.length = 0;
    change([item('oak', '/f/new')]);
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/new unsettled']);
  });

  test('a file nobody asked about the end of is switched at once', async () => {
    const { log, supervisor, change, setRoster } = rig();
    setRoster([item('oak', '/f/old')]);
    supervisor.onState('up');
    await supervisor.settled();
    log.length = 0;
    change([item('oak', '/f/new')]);
    await supervisor.settled();
    expect(log).toEqual(['attach oak claude-code /f/new']);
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
      clock: fixedClock(),
      mirror: {
        feed: undefined as never,
        view: () => undefined,
        fence: async () => undefined,
        page: undefined as never,
        after: undefined as never,
        around: undefined as never,
        search: undefined as never,
        record: undefined as never,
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
    clock: fixedClock(),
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
    clock: fixedClock(),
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

test('stop during an attachment fences its queued file change and reconnect', async () => {
  const { log, mirror, supervisor, setRoster, change } = rig();
  const gate = Promise.withResolvers<void>();
  mirror.attach = async id => {
    log.push(`attach ${id}`);
    await gate.promise;
    return null;
  };
  setRoster([item('oak')]);
  supervisor.onState('up');
  await settle();
  change([item('oak', '/f/next')]);
  await settle();
  supervisor.onState('up');
  supervisor.stop();
  gate.resolve();
  await supervisor.settled();
  expect(log).toEqual(['attach oak', 'link', 'unlink']);
});

test('a healthy roster addition starts while another ferret drains its outgoing path', async () => {
  const files = memoryFiles();
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const old = '/demo/outgoing.jsonl';
  const next = '/demo/incoming.jsonl';
  const fresh = '/demo/healthy.jsonl';
  const host = tailRig({
    files: {
      ...files,
      read: async (file, from, max) => {
        if (file === old && max === 0) {
          started.resolve();
          await pending.promise;
        }
        return files.read(file, from, max);
      },
    },
  });
  files.append(old, line('old'));
  files.append(next, line('new'));
  files.append(fresh, line('healthy'));
  const conn = await host.connect();
  const mirror = createTailMirror({ clock: host.time, newId: nextId });
  let wanted = [item('oak', old, 'fake')];
  let changed = () => {};
  const supervisor = createTailSupervisor({
    clock: fixedClock(),
    mirror,
    peer: () => conn.peer,
    roster: {
      list: () => wanted,
      onChange: listener => {
        changed = listener;
        return () => {};
      },
    },
  });
  supervisor.onState('up');
  await supervisor.settled();
  wanted = [item('oak', next, 'fake'), item('elm', fresh, 'fake')];
  changed();
  await started.promise;
  await host.time.advance(1_000);
  await settle();
  const healthyStarted = files.watched.get(fresh)?.size ?? 0;
  pending.resolve();
  await supervisor.settled();
  supervisor.stop();
  await host.host.stop();
  expect(healthyStarted).toBe(1);
});

test('one pending detach does not hold a healthy attachment and settled joins them both', async () => {
  const { mirror, supervisor, change, setRoster, log } = rig();
  const gate = Promise.withResolvers<void>();
  mirror.detach = async id => {
    log.push(`detach ${id}`);
    await gate.promise;
  };
  setRoster([item('oak')]);
  supervisor.onState('up');
  await supervisor.settled();
  change([item('elm')]);
  let settled = false;
  const done = supervisor.settled().then(() => {
    settled = true;
  });
  await settle();
  const attached = log.includes('attach elm claude-code /f/elm');
  const joined = !settled;
  gate.resolve();
  await done;
  supervisor.stop();
  expect(attached).toBe(true);
  expect(joined).toBe(true);
});

test('an unanswered link does not hold live roster work and settled still joins the link', async () => {
  const { mirror, supervisor, change, log } = rig();
  const gate = Promise.withResolvers<boolean>();
  mirror.link = async () => {
    log.push('link');
    return await gate.promise;
  };
  supervisor.onState('up');
  await settle();
  change([item('elm')]);
  let settled = false;
  const done = supervisor.settled().then(() => {
    settled = true;
  });
  await settle();
  const attached = log.includes('attach elm claude-code /f/elm');
  const joined = !settled;
  gate.resolve(true);
  await done;
  supervisor.stop();
  expect(attached).toBe(true);
  expect(joined).toBe(true);
});

test('one ferret keeps file changes in order while another lane proceeds', async () => {
  const { mirror, supervisor, change, setRoster, log } = rig();
  const gate = Promise.withResolvers<void>();
  mirror.attach = async (id, _harness, file) => {
    log.push(`attach ${id} ${file}`);
    if (file === '/f/first') await gate.promise;
    return null;
  };
  setRoster([item('oak', '/f/first')]);
  supervisor.onState('up');
  await settle();
  change([item('oak', '/f/second'), item('elm')]);
  await settle();
  change([item('oak', '/f/third'), item('elm')]);
  await settle();
  expect(log).toEqual(['attach oak /f/first', 'link', 'attach elm /f/elm']);
  gate.resolve();
  await supervisor.settled();
  expect(log.slice(-2)).toEqual(['attach oak /f/second', 'attach oak /f/third']);
  supervisor.stop();
});

test('a rejected attachment ends only its lane and later wishes still run', async () => {
  const { mirror, supervisor, change, setRoster, log } = rig();
  mirror.attach = async (id, _harness, file) => {
    log.push(`attach ${id} ${file}`);
    if (file === '/f/refused') throw new Error('invented attach failure');
    return null;
  };
  setRoster([item('oak', '/f/refused')]);
  supervisor.onState('up');
  await supervisor.settled();
  change([item('oak', '/f/retry'), item('elm')]);
  await supervisor.settled();
  expect(log).toEqual(['attach oak /f/refused', 'link', 'attach oak /f/retry', 'attach elm /f/elm']);
  supervisor.stop();
});

test('a synchronous control failure does not hold the next state change', async () => {
  const { mirror, log } = rig();
  const supervisor = createTailSupervisor({
    clock: fixedClock(),
    mirror,
    peer: () => {
      throw new Error('invented missing peer');
    },
    roster: { list: () => [], onChange: () => () => {} },
  });
  supervisor.onState('up');
  supervisor.onState('stopped');
  await supervisor.settled();
  expect(log).toEqual(['unlink']);
  supervisor.stop();
});

test('what a file is goes with the attach, and a file that is now something else is attached again', async () => {
  const { log, mirror, supervisor, change, setRoster } = rig();
  mirror.attach = async (ferret, harness, file, more) => {
    log.push(`attach ${ferret} ${harness} ${file} ${more?.format ?? '-'}`);
    return null;
  };
  setRoster([item('oak')]);
  supervisor.onState('up');
  await supervisor.settled();
  log.length = 0;
  change([{ ...item('oak'), format: 'acp-v1' }]);
  await supervisor.settled();
  change([{ ...item('oak'), format: 'acp-v1' }]);
  await supervisor.settled();
  expect(log).toEqual(['attach oak claude-code /f/oak acp-v1']);
});

test('the session of a database goes with the attach, and a ferret now in another session is attached again', async () => {
  const { log, mirror, supervisor, change, setRoster } = rig();
  mirror.attach = async (ferret, _harness, file, more) => {
    log.push(`attach ${ferret} ${file} ${more?.format ?? '-'} ${more?.session ?? '-'}`);
    return null;
  };
  setRoster([item('oak')]);
  supervisor.onState('up');
  await supervisor.settled();
  log.length = 0;
  change([{ ...item('oak'), format: 'opencode-db', session: 'ses_1' }]);
  await supervisor.settled();
  change([{ ...item('oak'), format: 'opencode-db', session: 'ses_1' }]);
  await supervisor.settled();
  change([{ ...item('oak'), format: 'opencode-db', session: 'ses_2' }]);
  await supervisor.settled();
  expect(log).toEqual(['attach oak /f/oak opencode-db ses_1', 'attach oak /f/oak opencode-db ses_2']);
});
