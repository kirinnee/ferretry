import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOME_PLUGINS_TEXT } from '@ferretry/kernel/contract';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A NEW home runs Agenda, Board and Topics from its first start: the daemon writes `config/plugins.yaml` (`work: on`) right
 * after `home.json`, and Loops stays off. A real daemon on a home that does not exist yet and the real `fy`, read back from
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
    .find(line => line.startsWith(`${id} `))
    ?.split(/\s+/u)[2];
};

describe('a new home on a real daemon', () => {
  it('runs Agenda, Board and Topics from the first start, and Loops off', async () => {
    should(await file()).equal(HOME_PLUGINS_TEXT);
    should(await stateOf('agenda')).equal('on');
    should(await stateOf('board')).equal('on');
    should(await stateOf('topics')).equal('on');
    should(await stateOf('loops')).equal('off');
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
