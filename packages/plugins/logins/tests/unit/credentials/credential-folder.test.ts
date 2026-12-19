import { describe, it } from 'bun:test';
import should from 'should';
import {
  CREDENTIAL_FOLDER_WARN_ENTRIES,
  ChildFolderGuard,
  type CredentialFolderCount,
  cacheNamesOf,
  crowdedFolders,
  crowdedFoldersFinding,
  isFolderCacheName,
  isSignInCacheName,
  loginFoldersCheck,
} from '../../../daemon/lib/credentials/credential-folder.ts';

const count = (id: string, entries: number, caches: readonly string[] = [], capped = false): CredentialFolderCount => ({
  id,
  entries,
  capped,
  caches,
});

describe('which names in a login folder are caches', () => {
  it('should name the Codex caches measured at 0.170.0, and its SQLite files with their wal and shm', () => {
    for (const name of [
      '.tmp',
      'skills',
      'installation_id',
      'state_5.sqlite',
      'state_5.sqlite-wal',
      'logs_2.sqlite-shm',
    ])
      should(isFolderCacheName(name)).equal(true);
  });

  it('should never name a sign-in file or an unknown name, so the sweep cannot reach them', () => {
    for (const name of [
      'auth.json',
      'usage.json',
      'sign-in',
      'config.toml',
      '.credentials.json',
      'notes.txt',
      'state.sqlite',
    ])
      should(isFolderCacheName(name)).equal(false);
  });

  it('should name Claude’s caches only inside its sign-in folder, and never its account file', () => {
    should(isSignInCacheName('projects')).equal(true);
    should(isSignInCacheName('.claude.json')).equal(false);
    should(isSignInCacheName('skills')).equal(false);
    should(cacheNamesOf(['projects', '.claude.json', 'todos'], true)).deepEqual(['projects', 'todos']);
    should(cacheNamesOf(['projects', 'auth.json', '.tmp'], false)).deepEqual(['.tmp']);
  });
});

describe('the crowded login folders', () => {
  it('should list only the folders past the warning size, largest first', () => {
    const crowded = crowdedFolders([
      count('a', 3),
      count('b', 900),
      count('c', CREDENTIAL_FOLDER_WARN_ENTRIES),
      count('d', 5_000),
    ]);

    should(crowded.map(folder => folder.id)).deepEqual(['d', 'b']);
  });

  it('should order equal sizes by id', () => {
    should(crowdedFolders([count('z', 600), count('m', 600)]).map(folder => folder.id)).deepEqual(['m', 'z']);
  });

  it('should say which folder, how many entries, and what to delete', () => {
    const finding = crowdedFoldersFinding([count('codex-team', 16_000, ['.tmp', 'skills'], true)]);

    should(finding.detail).containEql('"codex-team" holds at least 16000 entries');
    should(finding.fix).containEql('.tmp, skills');
    should(finding.fix).containEql('never auth.json');
  });

  it('should name three folders and count the rest, and fall back to a general fix when no cache is named', () => {
    const finding = crowdedFoldersFinding([count('a', 900), count('b', 800), count('c', 700), count('d', 600)]);

    should(finding.detail).containEql('1 more are as crowded');
    should(finding.fix).containEql('except auth.json, usage.json and sign-in/');
  });
});

describe('the doctor row for login folders', () => {
  it('should be ok when every folder holds only its sign-in', async () => {
    const check = loginFoldersCheck(async () => [count('a', 3)]);

    should(check.id).equal('logins-store');
    should(await check.run()).match({ state: 'ok' });
  });

  it('should warn with the folder, the count and the fix when one is crowded', async () => {
    const found = await loginFoldersCheck(async () => [count('codex-team', 10_000, ['.tmp'], true)]).run();

    should(found.state).equal('warn');
    should(found.detail).containEql('codex-team');
    should(found.fix).containEql('.tmp');
  });

  it('should warn, not throw, when the folders cannot be listed', async () => {
    const found = await loginFoldersCheck(async () => {
      throw new Error('denied');
    }).run();

    should(found.state).equal('warn');
    should(found.detail).not.containEql('denied');
  });
});

describe('the sweep around a harness child', () => {
  const guardOf = () => {
    const swept: string[] = [];
    return { swept, guard: new ChildFolderGuard(async folder => void swept.push(folder)) };
  };

  it('should sweep before the child starts and after it ends', async () => {
    const { swept, guard } = guardOf();
    const seen: string[][] = [];

    const result = await guard.around('/c/a', async () => {
      seen.push([...swept]);
      return 7;
    });

    should(result).equal(7);
    should(seen).deepEqual([['/c/a']]);
    should(swept).deepEqual(['/c/a', '/c/a']);
  });

  it('should not sweep a folder while another child is still running in it, and the last one out sweeps', async () => {
    const { swept, guard } = guardOf();
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const running = new Promise<void>(resolve => (started = resolve));
    const first = guard.around('/c/a', () => {
      started();
      return new Promise<void>(resolve => (release = resolve));
    });
    await running;

    await guard.around('/c/a', async () => undefined);
    should(swept).deepEqual(['/c/a']); // only the sweep before the first child: nothing swept under it

    release();
    await first;
    should(swept).deepEqual(['/c/a', '/c/a']);
  });

  it('should keep one folder’s children apart from another’s', async () => {
    const { swept, guard } = guardOf();
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const running = new Promise<void>(resolve => (started = resolve));
    const held = guard.around('/c/a', () => {
      started();
      return new Promise<void>(resolve => (release = resolve));
    });
    await running;

    await guard.around('/c/b', async () => undefined);

    should(swept.filter(folder => folder === '/c/b')).have.length(2);
    release();
    await held;
  });

  it('should let the child’s own failure through, sweeping after it, and never let a failed sweep fail the child', async () => {
    const swept: string[] = [];
    const guard = new ChildFolderGuard(async folder => {
      swept.push(folder);
      throw new Error('cannot remove');
    });

    should(await guard.around('/c/a', async () => 'ran')).equal('ran');
    await guard
      .around('/c/a', async () => Promise.reject(new Error('child failed')))
      .then(
        () => should.fail('no failure', 'a failure', 'the child failed'),
        (error: Error) => should(error.message).equal('child failed'),
      );
    should(swept).have.length(4);
  });
});

describe('a child that arrives while a sweep is in flight', () => {
  /** A guard whose sweeps each wait until the test lets that one end. */
  const slowGuard = () => {
    const events: string[] = [];
    const gates: (() => void)[] = [];
    const guard = new ChildFolderGuard(async folder => {
      events.push(`sweep start ${folder}`);
      await new Promise<void>(resolve => gates.push(resolve));
      events.push(`sweep end ${folder}`);
    });
    return { events, gates, guard };
  };
  const tick = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));

  it('should wait for the sweep after the last child before it starts, never starting under it', async () => {
    const { events, gates, guard } = slowGuard();
    const first = guard.around('/c/a', async () => void events.push('first runs'));
    await tick();
    gates.shift()?.(); // the sweep before the first child ends
    await tick();
    should(events).deepEqual(['sweep start /c/a', 'sweep end /c/a', 'first runs', 'sweep start /c/a']);

    const second = guard.around('/c/a', async () => void events.push('second runs')); // arrives mid-sweep
    await tick();
    should(events).not.containEql('second runs');

    gates.shift()?.(); // the sweep after the first child ends
    await tick();
    should(events.slice(4, 6)).deepEqual(['sweep end /c/a', 'sweep start /c/a']); // the second's own sweep-before
    should(events).not.containEql('second runs');

    gates.shift()?.();
    await tick();
    gates.shift()?.(); // the sweep after the second child
    await Promise.all([first, second]);
    should(events.indexOf('second runs')).greaterThan(events.indexOf('sweep end /c/a'));
    should(events.filter(event => event === 'sweep start /c/a')).have.length(4);
  });

  it('should share one sweep among children that arrive together, and start them all after it', async () => {
    const { events, gates, guard } = slowGuard();
    const runs = [1, 2, 3].map(n => guard.around('/c/a', async () => void events.push(`child ${n}`)));
    await tick();
    should(gates).have.length(1); // one sweep, not one per child
    should(events).deepEqual(['sweep start /c/a']);

    gates.shift()?.();
    await tick();
    should(events.slice(1, 5)).deepEqual(['sweep end /c/a', 'child 1', 'child 2', 'child 3']);
    gates.shift()?.(); // the one sweep after the last child out
    await Promise.all(runs);
    should(events.filter(event => event === 'sweep start /c/a')).have.length(2);
  });

  it('should not hold a child in another folder behind it', async () => {
    const { events, gates, guard } = slowGuard();
    const held = guard.around('/c/a', async () => undefined);
    await tick();
    const other = guard.around('/c/b', async () => void events.push('b runs'));
    await tick();
    should(gates).have.length(2); // /c/b sweeps on its own, beside /c/a's
    for (const open of gates.splice(0)) open();
    await tick();
    for (const open of gates.splice(0)) open();
    await Promise.all([held, other]);
    should(events).containEql('b runs');
  });
});
