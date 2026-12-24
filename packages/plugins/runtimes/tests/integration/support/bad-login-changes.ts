import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, CLEAN, type How, OTHER, rig } from './bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * ONE BAD LOGIN FILE STOPS NOTHING ELSE. Login X has two runtimes and login Y has one. X's file then either WAITS for the owner (a
 * hand edit that loosens it: the old version stays in effect) or has a MISTAKE (its last good version stays in effect). Measured on
 * the live build, every change was then refused with "the login X keeps its variables as ... which Logins withheld": also an add,
 * a rename, a disable and an enable of Y's runtimes, and the removal of one of X's two runtimes, though the sentence offered
 * exactly that. The version IN EFFECT decides: X's runtimes go on working with it, every change is written, and nothing a stand-in
 * could have written is ever written. ONE daemon for the file's rows; each row its own runtime names; the restart row is last.
 */
export function badLoginChangeRows(how: How): void {
  let daemon: FreshDaemon;
  const t = rig(() => daemon);

  describe(`login X is ${how}`, () => {
    beforeAll(async () => {
      daemon = await startFreshDaemon({ signedInToClaude: true });
      await t.applied({ kind: 'setup.import', include: ['claude-code'] });
      await t.put('logins/x.yaml', CLEAN);
      await t.put('logins/y.yaml', OTHER);
      await t.seed('x-one', 'x');
      await t.seed('x-two', 'x');
      await t.seed('y-one', 'y');
      await t.breakLogin('x', how);
    });
    afterAll(async () => {
      await daemon?.stop();
    });

    it('every change on login Y is written: add, rename, disable, enable', async () => {
      await t.add('y-two', 'y');
      await t.applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });
      await t.applied({ kind: 'runtime.disable', name: 'y-renamed' });
      expect(await t.names('y-')).toContain('y-renamed');
      await t.applied({ kind: 'runtime.enable', name: 'y-renamed' });

      expect(await t.names('y-')).toEqual(['y-renamed', 'y-two']);
    });

    it('one of X’s two runtimes can be removed, and the other goes on', async () => {
      await t.applied({ kind: 'runtime.remove', name: 'x-two' });

      expect(await t.names('x-')).toEqual(['x-one']);
    });

    it('X’s own runtimes keep running on the version in effect: a change of one is written too', async () => {
      await t.applied({ kind: 'runtime.rename', name: 'x-one', to: 'x-renamed' });

      expect(await t.names('x-')).toEqual(['x-renamed']);
    });

    it('nothing a stand-in carries is ever written into a wrapper, and X’s runtime keeps its wrapper', async () => {
      await t.add('y-three', 'y');

      const wrappers = await t.noStandIn();
      expect(wrappers.some(name => name.endsWith('/x-renamed') || name.endsWith('/x-one'))).toBe(true);
    });

    it('after a restart with the file still that way, the same changes are written', async () => {
      await daemon.restart();
      expect(await t.eventually(() => t.stateOf('x'), state => state === BAD[how].state)).toBe(BAD[how].state);

      await t.add('y-four', 'y');
      await t.applied({ kind: 'runtime.remove', name: 'y-three' });

      expect(await t.names('y-')).toEqual(['y-four', 'y-renamed', 'y-two']);
    });
  });
}
