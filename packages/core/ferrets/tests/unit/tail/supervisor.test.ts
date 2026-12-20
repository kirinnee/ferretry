import { describe, expect, test } from 'bun:test';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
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
  return { log, supervisor, change, setRoster: (next: RosterItem[]) => (roster = next), listeners };
}

describe('the tail supervisor wiring', () => {
  test('when the host is up it links, then attaches every ferret the roster names', async () => {
    const { log, supervisor, setRoster } = rig();
    setRoster([item('oak'), item('elm', '/f/elm', 'codex')]);
    supervisor.onState('up');
    await supervisor.settled();
    expect(log).toEqual(['link', 'attach oak claude-code /f/oak', 'attach elm codex /f/elm']);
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
    expect(log).toEqual([
      'link',
      'attach oak claude-code /f/oak',
      'unlink',
      'unlink',
      'link',
      'attach oak claude-code /f/oak',
    ]);
  });

  test('a host that did not answer the link is not given the roster, and a change while it is down waits', async () => {
    const { log, supervisor, change, setRoster } = rig({ linkAnswers: [false] });
    setRoster([item('oak')]);
    supervisor.onState('up');
    await supervisor.settled();
    change([item('oak'), item('elm')]);
    await supervisor.settled();
    expect(log).toEqual(['link']);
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
