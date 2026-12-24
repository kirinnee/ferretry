import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';
import { BAD, CLEAN, OTHER, rig } from '../support/bad-login-rig.ts';

setDefaultTimeout(300_000);

/**
 * AFTER A RESTART WITH THE FILE STILL THAT WAY, the same changes are written: the version in effect survives a restart (the kernel
 * keeps what was accepted), so a login whose file waits or does not check stops nothing else on the next boot either. One daemon;
 * the held pair and the broken pair are two logins each, so the rows cannot see each other.
 */
let daemon: FreshDaemon;
const t = rig(() => daemon);

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await t.applied({ kind: 'setup.import', include: ['claude-code'] });
  for (const how of ['held', 'broken'] as const) {
    await t.put(`logins/x${how}.yaml`, CLEAN);
    await t.put(`logins/y${how}.yaml`, OTHER);
    await t.seed(`x${how}-one`, `x${how}`);
    await t.seed(`x${how}-two`, `x${how}`);
    await t.seed(`y${how}-one`, `y${how}`);
  }
});
afterAll(async () => {
  await daemon?.stop();
});

describe.each(['held', 'broken'] as const)('login X is %s and the machine restarts', how => {
  it('the same changes are written: an add on Y and the removal of one of X’s two', async () => {
    await t.breakLogin(`x${how}`, how);
    await daemon.restart();
    expect(await t.eventually(() => t.stateOf(`x${how}`), state => state === BAD[how].state)).toBe(BAD[how].state);

    await t.add(`y${how}-two`, `y${how}`);
    await t.applied({ kind: 'runtime.remove', name: `x${how}-two` });

    expect(await t.names(`y${how}-`)).toEqual([`y${how}-one`, `y${how}-two`]);
    expect(await t.names(`x${how}-`)).toEqual([`x${how}-one`]);
  });
});
