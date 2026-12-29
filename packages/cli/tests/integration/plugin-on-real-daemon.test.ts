import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy plugin on|off` against a REAL 5.0 daemon, from the state the owner is really in: a fresh home with NO
 * `config/plugins.yaml`. The real `fy` writes the file through the kernel's person-only route and then restarts the
 * daemon through `fy daemon restart` (a real second `fyd`), because the daemon picks its plugins at boot. Everything is
 * read back from the daemon that answers afterwards (`fy plugin list`, `fy daemon status`) and from the file it keeps,
 * so a verb that said "turned on" and left the daemon off, or an agent that got through, cannot pass.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { restartable: true });
});
afterAll(async () => await daemon?.dispose());

const file = async (): Promise<string | undefined> =>
  await readFile(join(daemon.home, 'config/plugins.yaml'), 'utf8').catch(() => undefined);

/** The `STATE` column of `fy plugin list` for one plugin: what the RUNNING daemon says. */
const stateOf = async (id: string): Promise<string | undefined> => {
  const ran = await daemon.fy('owner', ['plugin', 'list']);
  expect(ran.code, ran.err).toBe(0);
  return ran.out
    .split('\n')
    .map(line => line.split(/\s{2,}/u))
    .find(cells => cells[1] === id)?.[3];
};

describe('fy plugin on|off against a real daemon: one command, really on', () => {
  it('starts with Board, Agenda and Topics off and plugins.yaml missing, and says turn Work on with the one command', async () => {
    should(await file()).equal(undefined);
    should(await stateOf('agenda')).equal('off');
    should(await stateOf('board')).equal('off');
    should(await stateOf('topics')).equal('off');
    const status = await daemon.fy('owner', ['daemon', 'status']);
    should(status.out).containEql('Board, Agenda and Topics off until you turn Work on: `fy plugin on agenda`');
  });

  it('refuses an agent, in the kernel as well as in the pane, and leaves the file as it was', async () => {
    const pane = await daemon.fy('f1', ['plugin', 'on', 'agenda']);
    expect(pane.code).not.toBe(0);
    should(pane.out).not.containEql('Turned');
    should(await file()).equal(undefined);
    // The same write with the ferret's own bearer, skipping the CLI pane guard: the KERNEL refuses it.
    const raw = await daemon.call(
      'PUT',
      '/v1/config/file',
      { path: 'plugins.yaml', text: 'work: on\n', etag: 'absent' },
      { authorization: `Bearer ${daemon.tokenOf('f1')}` },
    );
    should(raw.status).equal(403);
    should(raw.text).containEql('owner_only');
    should(await file()).equal(undefined);
  });

  it('turns Agenda on alone in ONE command: writes work: on and an off line for Board and Topics, restarts, and only Agenda runs', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out)
      .containEql('Turned Agenda on.\n')
      .and.not.containEql('together')
      .and.containEql('Restarting the daemon so Agenda starts.')
      .and.containEql('Agenda is now on.');
    should(await file())
      .match(/^work: on$/mu)
      .and.match(/^ {2}board: off$/mu)
      .and.match(/^ {2}topics: off$/mu);
    should(await stateOf('agenda')).equal('on');
    should(await stateOf('board')).equal('off');
    should(await stateOf('topics')).equal('off');
    const status = await daemon.fy('owner', ['daemon', 'status']);
    should(status.out).not.containEql('turn Work on');
    should(status.out).containEql('Board turned off in config/plugins.yaml: `fy plugin on board`');
    should(status.out).containEql('Topics turned off in config/plugins.yaml: `fy plugin on topics`');
  });

  it('turns Board on later: its off line turns to on, Agenda stays on and Topics stays off', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'on', 'board']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).containEql('Turned Board on.\n').and.containEql('Board is now on.');
    should(await file())
      .match(/^ {2}board: on$/mu)
      .and.match(/^ {2}topics: off$/mu);
    should(await stateOf('board')).equal('on');
    should(await stateOf('agenda')).equal('on');
    should(await stateOf('topics')).equal('off');
  });

  it('says already on the second time, writes nothing and does not restart again', async () => {
    const before = await file();
    const ran = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).equal('Agenda is already on.\n');
    should(await file()).equal(before);
  });

  it('turns one work plugin off with its own line, and the restarted daemon runs Board but not Agenda', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'off', 'agenda']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).containEql('Turned Agenda off.').and.containEql('Agenda is now off.');
    should(await file())
      .match(/^work: on$/mu)
      .and.containEql('agenda: off');
    should(await stateOf('agenda')).equal('off');
    should(await stateOf('board')).equal('on');
  });

  it('with --no-restart writes only, and the next plain run restarts to catch the daemon up', async () => {
    const ran = await daemon.fy('owner', ['plugin', 'on', 'agenda', '--no-restart']);
    expect(ran.code, ran.err).toBe(0);
    should(ran.out).containEql('starts when the daemon restarts: `fy daemon restart`');
    should(await stateOf('agenda')).equal('off');
    const status = await daemon.fy('owner', ['daemon', 'status']);
    should(status.out).containEql('Agenda on in config/plugins.yaml but not started: restart the daemon');
    const catchUp = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(catchUp.code, catchUp.err).toBe(0);
    should(catchUp.out)
      .containEql('config/plugins.yaml already turns Agenda on; restarting the daemon to start it.')
      .and.containEql('Agenda is now on.');
    should(await stateOf('agenda')).equal('on');
  });
});
