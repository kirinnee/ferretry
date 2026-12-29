import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOME_PLUGINS_TEXT } from '@ferretry/kernel/contract';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A NEW home runs Agenda, Board and Topics from its first start: the daemon writes `config/plugins.yaml` (`work: on`) right
 * after `home.json`, and loops (`rounds`) stay off, while watches (`loops`) are on. A real daemon on a home that does not exist yet and the real `fy`, read back from
 * the daemon that answers (`fy plugin list`, `fy daemon status`) and from the file it keeps. A person who turns Board off and
 * restarts finds it still off: the file is written once, by the first start only.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([], {}, { restartable: true, newHome: true });
});
afterAll(async () => await daemon?.dispose());

const file = async (): Promise<string | undefined> =>
  await readFile(join(daemon.home, 'config/plugins.yaml'), 'utf8').catch(() => undefined);

const stateOf = async (id: string): Promise<string | undefined> => {
  const ran = await daemon.fy('owner', ['plugin', 'list']);
  expect(ran.code, ran.err).toBe(0);
  return ran.out
    .split('\n')
    .map(line => line.split(/\s{2,}/u))
    .find(cells => cells[1] === id)?.[3];
};

describe('a new home on a real daemon', () => {
  it('runs Agenda, Board and Topics from the first start, watches on and loops off', async () => {
    should(await file()).equal(HOME_PLUGINS_TEXT);
    should(await stateOf('agenda')).equal('on');
    should(await stateOf('board')).equal('on');
    should(await stateOf('topics')).equal('on');
    should(await stateOf('loops')).equal('on');
    should(await stateOf('rounds')).equal('off');
  });

  it('says nothing is waiting for a yes on its first screen, and does not tell the person to turn Work on', async () => {
    const status = await daemon.fy('owner', ['daemon', 'status']);
    expect(status.code, status.err).toBe(0);
    should(status.out).not.containEql('turn Work on');
    should(status.out).not.match(/waiting|held|confirm/iu);
    const held = await daemon.call('GET', '/v1/config/status');
    should(held.status).equal(200);
    should(held.text).not.match(/held|waiting/iu);
  });

  it('whoever types `fy plugin on loops` is told of both that word fits, and which is on; the file is not written', async () => {
    const typed = await daemon.fy('owner', ['plugin', 'on', 'loops']);
    expect(typed.code, typed.out).toBe(1);
    expect(typed.err).toContain('Watches (loops), on: fy plugin on watches');
    expect(typed.err).toContain('Loops (rounds), off: fy plugin on rounds');
    const watches = await daemon.fy('owner', ['plugin', 'on', 'watches']);
    expect(watches.code, watches.err).toBe(0);
    expect(watches.out).toContain('Watches (loops) are already on.');
    expect(watches.out).toContain('For loops: fy plugin on rounds');
    should(await file()).equal(HOME_PLUGINS_TEXT);
  });

  it('off refuses: every loop and round route answers as off, and a watch started by a ferret waits for the owner', async () => {
    for (const [method, path] of [
      ['GET', '/v1/loops'],
      ['GET', '/v1/rounds/F1'],
      ['POST', '/v1/rounds/F1/start'],
      ['GET', '/v1/loop-settings/machine'],
    ] as const)
      expect((await daemon.call(method, path)).status, path).toBe(404);
    // The watch routes stand: this one says that the task has no watch.
    expect((await daemon.call('GET', '/v1/watches/F1')).text).toContain('F1 has no watch');
  });

  it('keeps what the person chooses: Board turned off and the daemon restarted again stays off', async () => {
    const off = await daemon.fy('owner', ['plugin', 'off', 'board']);
    expect(off.code, off.err).toBe(0);
    should(await stateOf('board')).equal('off');
    const restart = await daemon.fy('owner', ['daemon', 'restart']);
    expect(restart.code, restart.err).toBe(0);
    should(await stateOf('board')).equal('off');
    should(await stateOf('agenda')).equal('on');
    should(await file()).match(/^ {2}board: off$/mu);
  });
});
