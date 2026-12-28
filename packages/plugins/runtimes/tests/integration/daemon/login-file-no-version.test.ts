import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, CLEAN, OTHER, rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * A LOGIN WITH NO VERSION IN EFFECT is set aside alone, and a raw secret cannot be put in effect. One daemon; the restart is each
 * row's own last step. No secret anywhere: the "raw" value is invented and only has to look like one.
 */
let daemon: FreshDaemon;
const t = rig(() => daemon);
const RAW = `${'sk-ant-api03-'}${'A'.repeat(50)}`;

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await t.applied({ kind: 'setup.import', include: ['claude-code'] });
  await t.put('logins/x.yaml', CLEAN);
  await t.put('logins/y.yaml', OTHER);
  await t.seed('x-one', 'x');
  await t.seed('x-two', 'x');
  await t.seed('y-one', 'y');
});
afterAll(async () => {
  await daemon?.stop();
});

describe('login Z has NO version in effect (its first file never checked) and a runtime file names it', () => {
  it('that runtime is set aside alone: every change on the other logins is written, now and after a restart', async () => {
    await Bun.write(`${daemon.home}/config/logins/z.yaml`, `${CLEAN}${BAD.broken.add}`);
    await t.put('runtimes/z-one.yaml', 'login: z\nprofile: claude-starter\n');
    expect(
      await t.eventually(
        () => t.stateOf('z'),
        state => state === 'invalid',
      ),
    ).toBe('invalid');

    await t.add('y-two', 'y');
    await t.applied({ kind: 'runtime.remove', name: 'x-two' });
    await daemon.restart();
    await t.applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });

    expect(await t.names('z-')).toEqual([]);
    expect(await t.names('y-')).toEqual(['y-renamed', 'y-two']);
    expect(await t.names('x-')).toEqual(['x-one']);
  });
});

describe('a raw secret in a login file', () => {
  // A write that holds a raw-looking value is refused, and so is a hand edit of one, so no version in effect can hold one: the
  // value stays in the file the person wrote and reaches no wrapper, home or settings file, and nothing else is stopped.
  it('cannot be put in effect: the file does not check, other changes are written, the value is on no disk but its own file', async () => {
    await Bun.write(`${daemon.home}/config/logins/rs.yaml`, `${CLEAN}  SYNTHETIC_TWO: ${RAW}\n`);
    expect(
      await t.eventually(
        () => t.stateOf('rs'),
        state => state === 'invalid',
      ),
    ).toBe('invalid');

    await t.add('y-three', 'y');
    await t.applied({ kind: 'runtime.remove', name: 'y-two' });
    await daemon.restart();
    await t.applied({ kind: 'runtime.rename', name: 'y-three', to: 'y-fourth' });

    expect(await t.holding(RAW)).toEqual([]);
    expect(await t.names('y-')).toEqual(['y-fourth', 'y-renamed']);
  });
});
