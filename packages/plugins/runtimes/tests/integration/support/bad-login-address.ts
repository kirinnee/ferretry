import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, type How, rig } from './bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * THE ADDRESS THAT WAITS REACHES NOTHING. A login's file is edited so it names ANOTHER address for its key, and the edit waits for
 * the owner (held) or does not check (broken). Until the owner's yes (or the fix) every wrapper, home and settings file on disk
 * holds the OLD address and the new one is nowhere, whatever is added, renamed or published meanwhile; after the yes the new one
 * arrives. One daemon per file; each row its own login with its own two addresses, so the rows cannot see each other.
 */
const oldHost = (id: string): string => `old-${id}.example.test`;
const newHost = (id: string): string => `new-${id}.example.test`;
const withAddress = (host: string): string =>
  `allowAutoMove: false\nstore: environment\nharness: claude-code\nenv:\n  ANTHROPIC_BASE_URL: https://${host}\n  SYNTHETIC_ONE: fixture-one\n`;

export function badAddressRows(how: How): void {
  let daemon: FreshDaemon;
  const t = rig(() => daemon);
  const first = `a${how}1`;
  const second = `a${how}2`;
  const third = `a${how}3`;
  const edited = (id: string): string => BAD[how].of(withAddress(newHost(id)));

  describe(`a login names another address and the edit is ${how}`, () => {
    beforeAll(async () => {
      daemon = await startFreshDaemon({ signedInToClaude: true });
      await t.applied({ kind: 'setup.import', include: ['claude-code'] });
      for (const id of [first, second, third]) {
        await t.put(`logins/${id}.yaml`, withAddress(oldHost(id)));
        await t.seed(`${id}-one`, id);
      }
      // One publish writes every login's runtime with its OLD address.
      await t.add('seed-one', first);
      for (const id of [first, second, third])
        expect(await t.holding(oldHost(id)), `${id}: the old address must be read by something`).not.toEqual([]);
    });
    afterAll(async () => {
      await daemon?.stop();
    });

    it('adds, renames and publishes runtimes on it: the new address is on no disk, the old one still is', async () => {
      await t.writeBy(first, edited(first), BAD[how].state);

      await t.add(`${first}-two`, first);
      await t.applied({ kind: 'runtime.rename', name: `${first}-one`, to: `${first}-renamed` });

      expect(await t.holding(newHost(first))).toEqual([]);
      expect(await t.holding(oldHost(first))).not.toEqual([]);
    });

    it('after the owner’s yes (or the fix) the new address arrives, and only then', async () => {
      await t.writeBy(second, edited(second), BAD[how].state);
      await t.applied({ kind: 'runtime.rename', name: `${second}-one`, to: `${second}-renamed` });
      expect(await t.holding(newHost(second))).toEqual([]);

      if (how === 'held') await t.confirm(second);
      else await t.put(`logins/${second}.yaml`, withAddress(newHost(second)));
      await t.add(`${second}-two`, second);

      expect(await t.holding(newHost(second))).not.toEqual([]);
    });

    it('after a restart the edit still waits: the new address is on no disk, the old one still is', async () => {
      await t.writeBy(third, edited(third), BAD[how].state);
      await daemon.restart();
      expect(
        await t.eventually(
          () => t.stateOf(third),
          state => state === BAD[how].state,
        ),
      ).toBe(BAD[how].state);
      await t.add(`${third}-two`, third);

      expect(await t.holding(newHost(third))).toEqual([]);
      expect(await t.holding(oldHost(third))).not.toEqual([]);
    });
  });
}
