import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, type How, rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * THE ADDRESS THAT WAITS REACHES NOTHING. A login's file is edited so it names ANOTHER address for its key, and the edit waits for
 * the owner (held) or does not check (broken). Until the owner's yes (or the fix) every wrapper, home and settings file on disk
 * holds the OLD address and the new one is nowhere, whatever is added, renamed or published meanwhile, and after a restart; after
 * the yes the new one arrives. One daemon; each row its own login with its own two addresses, so the rows cannot see each other.
 */
let daemon: FreshDaemon;
const t = rig(() => daemon);

const oldHost = (id: string): string => `old-${id}.example.test`;
const newHost = (id: string): string => `new-${id}.example.test`;
const withAddress = (host: string): string =>
  `store: environment\nharness: claude-code\nenv:\n  ANTHROPIC_BASE_URL: https://${host}\n  SYNTHETIC_ONE: fixture-one\n`;
const edited = (id: string, how: How): string => `${withAddress(newHost(id))}${BAD[how].add}`;

const LOGINS = ['aheld1', 'aheld2', 'abroken1', 'abroken2'] as const;

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await t.applied({ kind: 'setup.import', include: ['claude-code'] });
  for (const id of LOGINS) {
    await t.put(`logins/${id}.yaml`, withAddress(oldHost(id)));
    await t.seed(`${id}-one`, id);
  }
  // One publish writes every login's runtime with its OLD address.
  await t.add('seed-one', LOGINS[0]);
  for (const id of LOGINS)
    expect(await t.holding(oldHost(id)), `${id}: the old address must be read by something`).not.toEqual([]);
});
afterAll(async () => {
  await daemon?.stop();
});

describe.each([
  ['held', 'aheld1', 'aheld2'],
  ['broken', 'abroken1', 'abroken2'],
] as const)('a login names another address and the edit is %s', (how, first, second) => {
  it('adds, renames and publishes runtimes on it: the new address is on no disk, the old one still is', async () => {
    await t.writeBy(first, edited(first, how), BAD[how].state);

    await t.add(`${first}-two`, first);
    await t.applied({ kind: 'runtime.rename', name: `${first}-one`, to: `${first}-renamed` });

    expect(await t.holding(newHost(first))).toEqual([]);
    expect(await t.holding(oldHost(first))).not.toEqual([]);
  });

  it('after the owner’s yes (or the fix) the new address arrives, and only then', async () => {
    await t.writeBy(second, edited(second, how), BAD[how].state);
    await t.applied({ kind: 'runtime.rename', name: `${second}-one`, to: `${second}-renamed` });
    expect(await t.holding(newHost(second))).toEqual([]);

    if (how === 'held') await t.confirm(second);
    else await t.put(`logins/${second}.yaml`, withAddress(newHost(second)));
    await t.add(`${second}-two`, second);

    expect(await t.holding(newHost(second))).not.toEqual([]);
  });
});

it('after a restart the waiting edits are still unread: the new addresses of the rows left waiting are on no disk', async () => {
  await t.writeBy('aheld1', edited('aheld1', 'held'), BAD.held.state);
  await daemon.restart();
  await t.add('after-restart', 'aheld1');

  expect(await t.holding(newHost('aheld1'))).toEqual([]);
  expect(await t.holding(oldHost('aheld1'))).not.toEqual([]);
});
