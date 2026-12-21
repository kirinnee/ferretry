import { describe, expect, it } from 'bun:test';
import { peopleAttached } from '../../../../daemon/lib/session/console/index.ts';
import { PaneLook, type PaneLookPorts } from '../../../../daemon/lib/session/pane-look.ts';
import { parseAttachedClients, sessionClientsArguments } from '../../../../daemon/lib/tmux/commands.ts';

/**
 * WHO HAS A FERRET'S OWN PANE OPEN (the Warden's "held" for an interactive ferret): the app's Console (its polling lease)
 * plus every person's tmux client on the session. A read that fails is never "nobody".
 */
const look = (
  over: { readonly console?: boolean; readonly clients?: () => Promise<number | undefined> | number | undefined } = {},
) =>
  new PaneLook({
    consoleOpen: () => over.console ?? false,
    attachedClients: async () => (over.clients === undefined ? 0 : await over.clients()),
  } as unknown as PaneLookPorts);

describe('who has the own pane open', () => {
  it('should say nobody when no Console is open and no client is attached', async () => {
    expect(await look().watchers('f1')).toEqual({ kind: 'read', watchers: 0 });
  });

  it('should count an open Console', async () => {
    expect(await look({ console: true }).watchers('f1')).toEqual({ kind: 'read', watchers: 1 });
  });

  it('should count every attached tmux client, with or without a Console', async () => {
    expect(await look({ clients: () => 2 }).watchers('f1')).toEqual({ kind: 'read', watchers: 2 });
    expect(await look({ console: true, clients: () => 1 }).watchers('f1')).toEqual({ kind: 'read', watchers: 2 });
  });

  it('should count a Console opened while the tmux clients were being read', async () => {
    // The lease is sampled AFTER the tmux read, so a Console opened during it is not missed (the pane is then never ended).
    let console = false;
    const watching = new PaneLook({
      consoleOpen: () => console,
      attachedClients: async () => {
        await Promise.resolve();
        console = true;
        return 0;
      },
    } as unknown as PaneLookPorts);

    expect(await watching.watchers('f1')).toEqual({ kind: 'read', watchers: 1 });
  });

  it('should count a Console opened while the tmux clients could not be read', async () => {
    let console = false;
    const watching = new PaneLook({
      consoleOpen: () => console,
      attachedClients: async () => {
        await Promise.resolve();
        console = true;
        return undefined;
      },
    } as unknown as PaneLookPorts);

    expect(await watching.watchers('f1')).toEqual({ kind: 'read', watchers: 1 });
  });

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
  it('should ask about the session by exact name', () => {
    expect(sessionClientsArguments('fy-a')[0]).toBe('list-clients');
  });

  it('should count a person’s clients and never the daemon’s own control-mode ones', () => {
    expect(parseAttachedClients('')).toBe(0);
    expect(parseAttachedClients('1 client-12\n1 client-13\n')).toBe(0);
    expect(parseAttachedClients('0 /dev/pts/3\n1 client-12\n')).toBe(1);
    expect(parseAttachedClients('0 /dev/pts/3\n0 /dev/pts/9\n')).toBe(2);
  });

  it('should read a listing it cannot understand as unreadable, never as nobody', () => {
    expect(parseAttachedClients('no server running on /tmp/x')).toBeUndefined();
    expect(parseAttachedClients('0 /dev/pts/3\nerror')).toBeUndefined();
  });
});

describe('the people attached to a ferret’s session', () => {
  const tmuxAnswering = (code: number, stdout: string) => {
    const asked: (readonly string[])[] = [];
    return {
      asked,
      execute: async (args: readonly string[]) => {
        asked.push(args);
        return { code, stdout, stderr: '' };
      },
    };
  };

  it('should ask for the session’s clients and count the people among them', async () => {
    const tmux = tmuxAnswering(0, '0 /dev/pts/3\n1 client-12\n');

    expect(await peopleAttached(tmux, 'fy-a')).toBe(1);
    expect(tmux.asked).toEqual([sessionClientsArguments('fy-a')]);
  });

  it('should say nobody only when tmux listed no person', async () => {
    expect(await peopleAttached(tmuxAnswering(0, ''), 'fy-a')).toBe(0);
  });

  it('should say unreadable when tmux refused, or answered something that is not a listing', async () => {
    expect(await peopleAttached(tmuxAnswering(1, ''), 'fy-a')).toBeUndefined();
    expect(await peopleAttached(tmuxAnswering(0, 'garbage'), 'fy-a')).toBeUndefined();
  });
});
