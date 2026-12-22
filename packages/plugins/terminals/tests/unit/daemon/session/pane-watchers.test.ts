import { describe, expect, it } from 'bun:test';
import { peopleAttached } from '../../../../daemon/lib/session/console/index.ts';
import { PaneLook, type PaneLookPorts } from '../../../../daemon/lib/session/pane-look.ts';
import { parseAttachedClients } from '../../../../daemon/lib/tmux/commands.ts';

/**
 * WHO HAS A FERRET'S OWN PANE OPEN (the Warden's "held" for an interactive ferret): the app's Console (its polling lease)
 * plus every person's tmux client on the session. A read that fails is never "nobody". The counted read is proved through
 * the whole daemon half by `pane-watchers-wiring.test.ts`.
 */
const look = (
  over: { readonly console?: boolean; readonly clients?: () => Promise<number | undefined> | number | undefined } = {},
) =>
  new PaneLook({
    consoleOpen: () => over.console ?? false,
    attachedClients: async () => (over.clients === undefined ? 0 : await over.clients()),
  } as unknown as PaneLookPorts);

describe('who has the own pane open', () => {
  it('should say unreadable, never nobody, when the clients cannot be read', async () => {
    const unreadable = await look({ clients: () => undefined }).watchers('f1');
    const thrown = await look({
      clients: () => {
        throw new Error('tmux gone');
      },
    }).watchers('f1');
    const rejected = await look({ clients: () => Promise.reject(new Error('tmux gone')) }).watchers('f1');

    for (const read of [unreadable, thrown, rejected]) {
      expect(read.kind).toBe('unreadable');
      if (read.kind === 'unreadable') expect(read.reason.length).toBeGreaterThan(0);
    }
  });

  it('should still say an open Console holds it when the clients cannot be read', async () => {
    expect(await look({ console: true, clients: () => undefined }).watchers('f1')).toEqual({
      kind: 'read',
      watchers: 1,
    });
  });
});

describe('the tmux clients of a ferret’s session', () => {
  it('should read a listing it cannot understand as unreadable, never as nobody', () => {
    expect(parseAttachedClients('no server running on /tmp/x')).toBeUndefined();
    expect(parseAttachedClients('0 /dev/pts/3\nerror')).toBeUndefined();
  });
});

describe('the people attached to a ferret’s session', () => {
  const tmuxAnswering = (code: number, stdout: string) => ({
    execute: async (_args: readonly string[]) => ({ code, stdout, stderr: '' }),
  });

  it('should say unreadable when tmux refused, or answered something that is not a listing', async () => {
    expect(await peopleAttached(tmuxAnswering(1, ''), 'fy-a')).toBeUndefined();
    expect(await peopleAttached(tmuxAnswering(0, 'garbage'), 'fy-a')).toBeUndefined();
  });
});
