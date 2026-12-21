import { describe, expect, test } from 'bun:test';
import {
  allowedFolder,
  type ConsentPlaces,
  type ConsentStore,
  hostOffer,
  stopOrders,
} from '../../../host/link/lib/consent.ts';
import { runTailsConsent, type TailsConsentPorts } from '../../../host/link/lib/tails-consent.ts';

const FORBIDDEN = ['/home/box/.ferretry', '/home/box/.claude'];
const DAEMON = 'daemon-one';

/** A disk of folders: each path resolves to itself unless a link says otherwise. */
function box(folders: readonly string[] = ['/home/box/work', '/home/box/Other', '/srv/work']) {
  const there = new Set([...folders, ...FORBIDDEN]);
  const links = new Map<string, string>();
  /** Set to put another folder at a path. */
  const identities = new Map<string, string>();
  let text: string | undefined;
  let unsafe: string | undefined;
  const said: string[] = [];
  let daemon: string | undefined = DAEMON;
  // The lock as the disk gives it: one holder at a time, the next waits its turn.
  let turn: Promise<void> = Promise.resolve();
  let busy: string | undefined;
  let gate: (() => Promise<void>) | undefined;
  const store: ConsentStore = {
    read: async () => {
      if (unsafe !== undefined) throw new Error(unsafe);
      const seen = text;
      const held = gate;
      gate = undefined;
      await held?.();
      return seen;
    },
    lock: async () => {
      if (busy !== undefined) throw new Error(busy);
      const before = turn;
      let free: () => void = () => undefined;
      turn = new Promise<void>(resolve => (free = resolve));
      await before;
      return {
        commit: async next => {
          text = next;
          free();
        },
        release: async () => free(),
      };
    },
  };
  const places: ConsentPlaces & { readonly forbidden: string[] } = {
    realFolder: async path => {
      const real = links.get(path) ?? path;
      return there.has(real) ? real : undefined;
    },
    identity: async path => (there.has(path) ? (identities.get(path) ?? `id:${path}`) : undefined),
    forbidden: [...FORBIDDEN, '/home/box/.codex'],
  };
  const ports = (...args: string[]): TailsConsentPorts => ({
    args,
    user: 'box',
    daemon: async () => daemon,
    store,
    places,
    logins: async () => [{ harness: 'claude-code', name: 'host', signedIn: true }],
    say: line => void said.push(line),
  });
  const run = async (...args: string[]) => {
    said.length = 0;
    const code = await runTailsConsent(ports(...args));
    return { code, said: said.join('\n') };
  };
  return {
    run,
    store,
    places,
    there,
    links,
    identities,
    said,
    text: () => text,
    put: (next: string) => {
      text = next;
    },
    distrust: (why: string) => {
      unsafe = why;
    },
    /** The next read of the list waits for this. */
    holdRead: (until: () => Promise<void>) => {
      gate = until;
    },
    lockedBy: (why: string) => {
      busy = why;
    },
    pairedWith: (next: string | undefined) => {
      daemon = next;
    },
    offer: () =>
      hostOffer(
        store,
        places,
        daemon ?? '',
        async () => [],
        line => void said.push(line),
      ),
  };
}

const allow = (folder: string, ...more: string[]) => ['allow', folder, '--harness', 'claude-code', ...more];

describe('allowing a folder on a linked machine', () => {
  test('keeps the real path under its name, offers the name only, and says what it means', async () => {
    // Arrange
    const disk = box();
    disk.links.set('work-link', '/home/box/work');

    // Act
    const done = await disk.run(...allow('work-link'));

    // Assert
    expect(done.code).toBe(0);
    expect(done.said).toContain('Allowed /home/box/work as "work" for claude-code. Unattended (auto) ferrets: no.');
    expect(done.said).toContain('This lets daemon daemon-one run code here as the user "box"');
    expect(done.said).toContain('not a sandbox');
    expect(done.said).toContain('separate OS user');
    expect(done.said).toContain('skills, MCP servers, secrets or lessons');
    expect(await disk.offer()).toEqual({
      folders: [{ name: 'work', harness: ['claude-code'], auto: false }],
      logins: [],
    });
  });

  test('allows unattended ferrets only with --auto, and what was typed last replaces what was allowed', async () => {
    const disk = box();
    await disk.run(...allow('/home/box/work', '--auto', '--name', 'main'));
    expect((await disk.offer()).folders).toEqual([{ name: 'main', harness: ['claude-code'], auto: true }]);
    const again = await disk.run(...allow('/home/box/work'));
    expect(again.said).toContain('auto) ferrets: no');
    expect((await disk.offer()).folders).toEqual([{ name: 'main', harness: ['claude-code'], auto: false }]);
  });

  test.each([
    ['/home/box/.ferretry', 'holds keys or sign-ins'],
    ['/home/box/.claude', 'holds keys or sign-ins'],
    ['/home/box/nowhere', 'There is no folder'],
  ])('refuses %s and allows nothing', async (folder, why) => {
    const disk = box();
    const done = await disk.run(...allow(folder));
    expect(done.code).toBe(64);
    expect(done.said).toContain(why);
    expect(disk.text()).toBeUndefined();
  });

  test('refuses a folder inside a forbidden place, however it is reached', async () => {
    const disk = box();
    disk.there.add('/home/box/.claude/projects');
    disk.links.set('/home/box/innocent', '/home/box/.claude/projects');
    expect((await disk.run(...allow('/home/box/innocent'))).said).toContain('can never be allowed');
  });

  test.each([
    ['the home', '/home/box'],
    ['the root', '/'],
    ['a link to the home', '/srv/home-link'],
  ])('refuses %s, which contains the key and the sign-ins', async (_what, folder) => {
    const disk = box();
    disk.there.add('/').add('/home/box');
    disk.links.set('/srv/home-link', '/home/box');
    const done = await disk.run(...allow(folder, '--name', 'all'));
    expect(done.code).toBe(64);
    expect(done.said).toContain('contains /home/box/.ferretry');
    expect(done.said).toContain('allow a folder inside it instead');
    expect(disk.text()).toBeUndefined();
  });

  test('stops offering a folder that has come to contain a forbidden place', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    disk.places.forbidden.push('/srv/work/.claude');
    expect((await disk.offer()).folders).toEqual([]);
    expect((await disk.run('allowed')).said).toContain('moved, replaced or gone');
  });

  test('refuses a harness this host cannot run, a name that reads as anything else, and a name already used', async () => {
    const disk = box();
    expect((await disk.run('allow', '/srv/work', '--harness', 'codex')).said).toContain('--harness must be one of');
    expect((await disk.run(...allow('/srv/work', '--name', '../x'))).said).toContain('cannot be a folder');
    expect((await disk.run(...allow('/srv/work', '--name', 'Caps'))).said).toContain('cannot be a folder');
    expect((await disk.run(...allow('/home/box/Other'))).said).toContain('as "other"');
    await disk.run(...allow('/home/box/work'));
    expect((await disk.run(...allow('/srv/work'))).said).toContain('already names /home/box/work');
  });

  test('allows no more than 64 folders', async () => {
    const many = Array.from({ length: 65 }, (_, at) => `/srv/p${at}`);
    const disk = box(many);
    for (const folder of many.slice(0, 64)) expect((await disk.run(...allow(folder))).code).toBe(0);
    expect((await disk.run(...allow(many[64] as string))).said).toContain('No more than 64');
  });
});

describe('taking a folder back', () => {
  test('by name, by path, or by a link to it; a name it does not know changes nothing', async () => {
    const disk = box();
    for (const [which, folder] of [
      ['work', '/home/box/work'],
      ['/home/box/work', '/home/box/work'],
      ['work-link', '/home/box/work'],
    ]) {
      disk.links.set('work-link', '/home/box/work');
      await disk.run(...allow(folder as string));
      const done = await disk.run('deny', which as string);
      expect(done.said).toContain('Removed "work" (/home/box/work)');
      expect((await disk.offer()).folders).toEqual([]);
    }
    expect((await disk.run('deny', 'work')).said).toContain('Nothing is allowed by the name or path work');
  });

  test('a folder that has gone can still be taken back by its path, and is not offered meanwhile', async () => {
    const disk = box();
    await disk.run(...allow('/home/box/work'));
    disk.there.delete('/home/box/work');
    expect((await disk.offer()).folders).toEqual([]);
    expect((await disk.run('allowed')).said).toContain('moved, replaced or gone');
    expect((await disk.run('deny', '/home/box/work')).code).toBe(0);
  });

  test('a folder that now leads somewhere else is not the folder that was allowed', async () => {
    const disk = box();
    await disk.run(...allow('/home/box/work'));
    disk.links.set('/home/box/work', '/srv/work');
    expect((await disk.offer()).folders).toEqual([]);
  });
});

describe('the daemon a list is given to', () => {
  test('a machine with no pairing allows nothing', async () => {
    const disk = box();
    disk.pairedWith(undefined);
    for (const args of [allow('/srv/work'), ['deny', 'work']]) {
      const done = await disk.run(...args);
      expect(done.code).toBe(64);
      expect(done.said).toContain('pair first');
    }
    expect((await disk.run('allowed')).said).toContain('This machine is not paired with a daemon.');
    expect(disk.text()).toBeUndefined();
  });

  test('paired with another daemon, the list allows nothing and says so; paired with the same one, it is kept', async () => {
    // Arrange
    const disk = box();
    await disk.run(...allow('/srv/work'));

    // Act: another daemon.
    disk.pairedWith('daemon-two');
    disk.said.length = 0;
    const offered = await disk.offer();
    const offerSaid = disk.said.join();
    const shown = await disk.run('allowed');
    const denied = await disk.run('deny', 'work');

    // Assert
    expect(offered.folders).toEqual([]);
    expect(offerSaid).toContain('written for another daemon (daemon-one)');
    expect(shown.said).toContain('Paired with daemon daemon-two.');
    expect(shown.said).toContain('written for another daemon (daemon-one)');
    expect(shown.said).toContain('Nothing is allowed');
    expect(denied.code).toBe(64);
    expect(denied.said).toContain('another daemon');

    // Back to the first: still there.
    disk.pairedWith(DAEMON);
    expect((await disk.offer()).folders.map(folder => folder.name)).toEqual(['work']);
  });

  test('allowing under the new daemon starts its own list and says the old one is gone', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    disk.pairedWith('daemon-two');
    const done = await disk.run(...allow('/home/box/Other'));
    expect(done.said).toContain('allowed to the daemon paired before (daemon-one) are no longer kept');
    expect((await disk.offer()).folders.map(folder => folder.name)).toEqual(['other']);
    disk.pairedWith(DAEMON);
    expect((await disk.offer()).folders).toEqual([]);
  });
});

describe('two commands at once', () => {
  test('a folder taken back while another is being allowed stays taken back', async () => {
    // Arrange
    const disk = box();
    await disk.run(...allow('/srv/work', '--name', 'first'));
    let letGo: () => void = () => undefined;
    disk.holdRead(() => new Promise<void>(resolve => (letGo = resolve)));

    // Act: the allow has read the list, then the deny is typed, then the allow goes on.
    const allowing = disk.run(...allow('/home/box/work'));
    await new Promise(resolve => setTimeout(resolve, 5));
    const denying = disk.run('deny', 'first');
    await new Promise(resolve => setTimeout(resolve, 5));
    letGo();
    await Promise.all([allowing, denying]);

    // Assert
    expect((await disk.offer()).folders.map(folder => folder.name)).toEqual(['work']);
  });

  test('a command that cannot take its turn says why and changes nothing', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    disk.lockedBy('another command is running');
    for (const args of [allow('/home/box/work'), ['deny', 'work']]) {
      const done = await disk.run(...args);
      expect(done.code).toBe(64);
      expect(done.said).toBe('another command is running');
    }
  });
});

describe('showing what is allowed', () => {
  test('lists each folder with its harness and the logins, or says that nothing is', async () => {
    const disk = box();
    const empty = await disk.run('allowed');
    expect(empty.said).toContain('Nothing is allowed');
    expect(empty.said).toContain('claude-code login "host": signed in');
    await disk.run(...allow('/home/box/work', '--auto'));
    expect((await disk.run('allowed')).said).toContain('work  /home/box/work  claude-code  auto: yes\n');
  });

  test('says a login that is not signed in', async () => {
    const disk = box();
    const said: string[] = [];
    await runTailsConsent({
      args: ['allowed'],
      user: 'box',
      daemon: async () => DAEMON,
      store: disk.store,
      places: disk.places,
      logins: async () => [{ harness: 'claude-code', name: 'host', signedIn: false }],
      say: line => void said.push(line),
    });
    expect(said.at(-1)).toBe('claude-code login "host": not signed in');
  });
});

describe('a list that cannot be trusted allows nothing', () => {
  test.each([
    ['not JSON', '{'],
    ['another version', '{"version":2,"daemonId":"daemon-one","folders":[]}'],
    ['no daemon named', '{"version":1,"folders":[]}'],
    [
      'a harness nobody knows',
      '{"version":1,"daemonId":"daemon-one","folders":[{"name":"a","path":"/srv/work","harness":["sh"],"auto":true}]}',
    ],
  ])('damaged (%s): refused by every command and offered as nothing', async (_why, text) => {
    const disk = box();
    disk.put(text);
    for (const args of [['allowed'], allow('/srv/work'), ['deny', 'a']]) {
      const done = await disk.run(...args);
      expect(done.code).toBe(64);
      expect(done.said).toContain('damaged');
    }
    expect(disk.text()).toBe(text);
    disk.said.length = 0;
    expect((await disk.offer()).folders).toEqual([]);
    expect(disk.said.join()).toContain('damaged');
  });

  test('somebody else could have written it: the store says why, and that sentence is what is said', async () => {
    const disk = box();
    disk.distrust('allow.json is not private');
    expect((await disk.run('allowed')).said).toBe('allow.json is not private');
    const odd: ConsentStore = {
      read: () => Promise.reject('nope'),
      lock: () => Promise.reject(new Error('never asked')),
    };
    expect(
      (
        await hostOffer(
          odd,
          disk.places,
          DAEMON,
          async () => [],
          line => void disk.said.push(line),
        )
      ).folders,
    ).toEqual([]);
    expect(disk.said.at(-1)).toBe('allow.json could not be read.');
  });
});

describe('words the commands do not take', () => {
  test.each([
    [[]],
    [['forbid']],
    [['allow']],
    [['allow', '/srv/work']],
    [['allow', '/srv/work', '--harness']],
    [['allow', '/srv/work', '--harness', '--auto']],
    [['allow', '/srv/work', 'more', '--harness', 'claude-code']],
    [['allow', '/srv/work', '--harness', 'claude-code', '--force']],
    [['deny']],
    [['deny', 'a', 'b']],
    [['deny', '--auto']],
    [['allowed', 'x']],
  ])('%j says how it is used and changes nothing', async args => {
    const disk = box();
    const done = await disk.run(...args);
    expect(done.code).toBe(64);
    expect(done.said).toContain('Usage: fyd tails allow');
    expect(disk.text()).toBeUndefined();
  });
});

describe('the folder a start is checked against', () => {
  const look = async (disk: ReturnType<typeof box>, name = 'work') =>
    await allowedFolder(disk.store, disk.places, DAEMON, name);

  test('is the one allowed, as it is now', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work', '--auto'));
    expect(await look(disk)).toEqual({
      path: '/srv/work',
      identity: 'id:/srv/work',
      harness: ['claude-code'],
      auto: true,
    });
  });

  test('is refused once another folder is at its path, though the path is the same; allowing it again takes it', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    disk.identities.set('/srv/work', 'another');
    expect(await look(disk)).toEqual({
      refused: 'work is not the folder that was allowed: allow it again on that machine',
    });
    expect((await disk.offer()).folders).toEqual([]);
    await disk.run(...allow('/srv/work'));
    expect(await look(disk)).toMatchObject({ identity: 'another' });
  });

  test('is refused for a list written before folders were told apart', async () => {
    const disk = box();
    disk.put(
      JSON.stringify({
        version: 1,
        daemonId: DAEMON,
        folders: [{ name: 'work', path: '/srv/work', harness: ['claude-code'], auto: false }],
      }),
    );
    expect(await look(disk)).toMatchObject({ refused: expect.stringContaining('allow it again') });
  });

  test('is refused by a name never allowed, a list that cannot be trusted and a list for another daemon', async () => {
    const disk = box();
    expect(await look(disk, 'nothing')).toEqual({ refused: 'no folder named nothing is allowed on that machine' });
    await disk.run(...allow('/srv/work'));
    expect(await allowedFolder(disk.store, disk.places, 'daemon-two', 'work')).toMatchObject({
      refused: expect.stringContaining('another daemon'),
    });
    disk.distrust('allow.json is not private');
    expect(await look(disk)).toEqual({ refused: 'allow.json is not private' });
  });
});

describe('`deny --stop`', () => {
  const orders = async (disk: ReturnType<typeof box>) => await stopOrders(disk.store, DAEMON);

  test('takes the folder back and asks for its ferrets to be stopped; a plain deny asks for nothing', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    await disk.run(...allow('/home/box/work', '--name', 'second'));
    expect((await disk.run('deny', 'second')).said).toContain('keep running: add --stop');
    expect(await orders(disk)).toEqual([]);
    expect((await disk.run('deny', 'work', '--stop')).said).toContain('are stopped by the linked host');
    expect(await orders(disk)).toEqual(['work']);
  });

  test('works after a plain deny, is asked once however often it is typed, and allowing the name again takes it out', async () => {
    const disk = box();
    await disk.run(...allow('/srv/work'));
    await disk.run('deny', 'work');
    for (let times = 0; times < 2; times += 1) expect((await disk.run('deny', 'work', '--stop')).code).toBe(0);
    expect(await orders(disk)).toEqual(['work']);
    await disk.run(...allow('/srv/work'));
    expect(await orders(disk)).toEqual([]);
  });

  test('refuses a word that names no folder and could not, and a list that cannot be read asks nothing', async () => {
    const disk = box();
    expect((await disk.run('deny', 'Not A Name', '--stop')).code).toBe(64);
    await disk.run(...allow('/srv/work'));
    await disk.run('deny', 'work', '--stop');
    disk.distrust('allow.json is not private');
    expect(await orders(disk)).toEqual([]);
  });
});
