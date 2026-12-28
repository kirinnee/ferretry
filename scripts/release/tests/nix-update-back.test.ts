/**
 * `scripts/release/nix-update.sh back`: the way back to the version and the data from before an update, on the made-up machine of
 * `nix-update-machine.ts`. A file of its own because a test file may take 30 s.
 */
import { afterEach, describe as describeAnywhere, expect, test as testAnywhere } from 'bun:test';
import { renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { insideFence } from '../../../packages/core/kernel/contract/home.ts';
import { type Machine, cleanUp, machine, touched } from './nix-update-machine.ts';

// The script refuses every other system before it does anything.
const describe = describeAnywhere.skipIf(process.platform !== 'linux');
const test = testAnywhere.skipIf(process.platform !== 'linux');

afterEach(cleanUp);

describe('back', () => {
  const updated = (made: Machine = {}) => {
    const it = machine(made);
    expect(it.run(['update']).code).toBe(0);
    it.write('new data');
    it.clearCalls();
    return it;
  };

  test('brings back the program and the data, ends the ferrets first, and keeps the newer data and the copy', () => {
    const it = updated();
    const ran = it.run(['back'], '\n');
    expect(ran.err).toBe('');
    expect(ran.code).toBe(0);
    expect(touched(it.calls())).toEqual([
      'fy daemon stop',
      `tmux -S ${it.home}/state/terminals/tmux.sock kill-server`,
      'nix profile rollback --to 7',
      'fy daemon restart',
    ]);
    expect(ran.out).toContain('It ends the ferrets that run now (2) and closes the terminals open in the app.');
    expect(it.data()).toBe('old data');
    expect(it.program()).toBe('old');
    const newer = it.beside().find(name => name.includes('-newer-')) ?? '';
    expect(it.data(newer)).toBe('new data');
    expect(it.beside().filter(name => /-before-.*\d$/u.test(name))).toHaveLength(1);
    // Each of them holds logins and secrets, so Ferretry's file tools must refuse them as they refuse the home.
    for (const name of it.beside()) expect(insideFence(it.home, join(it.home, '..', name)), name).toBe(true);
  });

  test('another change to the nix profile since the update: it still finds the build of the copy', () => {
    const it = updated();
    it.otherProfileChange();
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.program()).toBe('old');
  });

  test('the stop is refused: the daemon is not started a second time, and nothing says it is down', () => {
    const it = updated({ before: { 'fy daemon stop': `[ -e "$0.once" ] && exit 1; : >"$0.once"` } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('Ferretry could not be stopped');
    expect(ran.err.trimEnd().split('\n').at(-1)).toContain('NOT done. Nothing was changed.');
    expect(ran.err).not.toContain('does not run as it should');
    expect(it.calls()).not.toContain('fy daemon restart');
    expect(it.data()).toBe('new data');
  });

  test('a signal while it copies: Ferretry runs again, and it is not called done', () => {
    const it = machine({ before: { 'tar -C': 'kill -INT "$PPID"' } });
    const ran = it.run(['update']);
    expect(ran.code).toBe(130);
    expect(ran.err).toContain('NOT done. Your data was not changed.');
    expect(it.running()).toBe(true);
    expect(it.program()).toBe('old');
  });

  test('a second Ctrl-C while Ferretry starts again does not leave it stopped', () => {
    const it = machine({ before: { 'tar -C': 'kill -INT "$PPID"', 'fy daemon restart': 'kill -INT "$PPID"' } });
    const ran = it.run(['update']);
    expect(it.running()).toBe(true);
    expect(ran.err).toContain('NOT done.');
  });

  const started = 'Ferretry was started meanwhile';
  test('a daemon started before the folders are renamed: nothing is renamed', () => {
    const it = updated({ before: { 'nix profile rollback': 'echo x >"$HOME/.ferretry/run/daemon.json"' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(it.data()).toBe('new data');
    expect(it.beside().some(name => name.includes('-newer-'))).toBe(false);
  });

  test('a daemon that is only starting before the folders are renamed: nothing is renamed', () => {
    const it = updated({ before: { 'nix profile rollback': 'start-a-daemon' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(it.data()).toBe('new data');
    expect(it.beside().some(name => name.includes('-newer-'))).toBe(false);
  });

  test('a daemon that shows only after the renames: nobody is told they are back, and no folder is moved again', () => {
    const it = updated();
    it.wrapMove('start-a-daemon');
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(started);
    expect(ran.err).toMatch(/NOT done\. The older version and the older data are in place, .* is untouched/u);
    expect(ran.out + ran.err).not.toContain('You are back');
    expect(it.data()).toBe('old data');
    expect(it.data(it.beside().find(name => name.includes('-newer-')))).toBe('new data');
    expect(it.data(it.beside().find(name => /-before-.*\d$/u.test(name)))).toBe('old data');
    expect(touched(it.calls()).at(-1)).toBe('fy daemon restart');
  });

  test('a helper of a daemon that lives on, before and after the renames: you are back', () => {
    const it = updated({ before: { 'nix profile rollback': "start-a-daemon '' tails" } });
    const ran = it.run(['back'], '\n');
    expect(ran.out).toContain('You are back.');
    expect(ran.code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  test('a new home that appears between the two renames is never moved into, and nobody is told they are back', () => {
    const it = updated();
    it.wrapMove('mkdir -p "$HOME/.ferretry/state"');
    const ran = it.run(['back'], '\n');
    expect(ran.code).not.toBe(0);
    expect(ran.out).not.toContain('You are back');
    expect(ran.err).toContain('rename one of them to');
  });

  test('ferrets that do not end: nothing is renamed and the version stays', () => {
    const it = updated({ pane: process.pid });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('did not end within 20 seconds');
    expect(it.data()).toBe('new data');
    expect(it.program()).toBe('new');
    expect(it.running()).toBe(true);
  });

  test('Ctrl-C while the folder is moved aside: the move is finished and the last line is true', () => {
    const it = updated();
    it.wrapMove('kill -INT "$PPID"');
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(0);
    expect(ran.out).toContain('You are back');
    expect(it.data()).toBe('old data');
    expect(it.running()).toBe(true);
  });

  test('the newest copy was deleted by hand: the older one is taken', () => {
    const it = updated();
    writeFileSync(join(it.home, '..', '.ferretry-before-29990101-000000.nix-generation'), '8\n/nowhere\n');
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  // Each run looks through every process of the computer: seconds on a busy server.
  test('a process an ended ferret left behind is found by its terminal, also by a later run', () => {
    const it = updated();
    const left = Bun.spawn([Bun.which('sleep') ?? 'sleep', '60'], {
      env: { TMUX: `${it.home}/state/terminals/tmux.sock,1,0` },
    });
    const ran = it.run(['back'], '\n');
    // The names of folders hold the second; the wait of 20 s between two runs is a stand-in here.
    Bun.sleepSync(1_100);
    const again = it.run(['back'], '\n');
    left.kill();
    expect(ran.err).toContain(`(kill ${String(left.pid)})`);
    expect(again.err).toContain(`(kill ${String(left.pid)})`);
    expect(it.data()).toBe('new data');
  }, 60_000);

  test('the folder is a link: a process that carries the name of the link is found too', () => {
    const it = updated();
    const link = join(it.home, '..', 'linked');
    symlinkSync(it.home, link);
    const left = Bun.spawn([Bun.which('sleep') ?? 'sleep', '60'], {
      env: { TMUX: `${link}/state/terminals/tmux.sock,1,0` },
    });
    const ran = it.run(['back'], '\n', { FY_HOME: link });
    left.kill();
    expect(ran.err).toContain(`${String(left.pid)} (`);
    expect(it.data()).toBe('new data');
  }, 60_000);

  test('a shell that was started from a terminal of the app: refused, because back would wait for itself', () => {
    const it = updated();
    const ran = it.run(['back'], '\n', { TMUX: `${it.home}/state/terminals/tmux.sock,1,0` });
    expect(ran.err).toContain("this terminal is one of Ferretry's own");
    expect(touched(it.calls())).toEqual([]);
  });

  test('typed in a terminal of the app: refused before the question, because back would close it', () => {
    const it = updated({ paneTty: 'not a tty' });
    const ran = it.run(['back'], '\n');
    expect(ran.err).toContain("this terminal is one of Ferretry's own");
    expect(touched(it.calls())).toEqual([]);
  });

  test('a run that was cut off between the two renames: the next one says where the data is and how to go on', () => {
    const it = updated();
    const user = join(it.home, '..');
    renameSync(it.home, join(user, '.ferretry-newer-20990101-000000'));
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain(
      `Run mv -T '${user}/.ferretry-newer-20990101-000000' '${user}/.ferretry', then this line again`,
    );
    expect(it.calls()).toEqual([]);
    renameSync(join(user, '.ferretry-newer-20990101-000000'), it.home);
    expect(it.run(['back'], '\n').code).toBe(0);
    expect(it.data()).toBe('old data');
  });

  test('the same cut with a linked folder: looked for beside the real one', () => {
    const it = updated();
    const user = join(it.home, '..');
    symlinkSync(it.home, join(user, 'linked'));
    renameSync(it.home, join(user, '.ferretry-newer-20990101-000000'));
    const ran = it.run(['back'], '\n', { FY_HOME: join(user, 'linked') });
    expect(ran.err).toContain(`Run mv -T '${user}/.ferretry-newer-20990101-000000' '${user}/.ferretry', then`);
  });

  test('says before it asks: the app may not work with the older version, and a removed device gets in again', () => {
    const ran = updated().run(['back'], '\n');
    const said = ran.out.split('\n');
    const asked = said.findIndex(line => line.includes('Press Enter to go back'));
    for (const word of ['The app in your browser stays new', 'fy device revoke']) {
      const at = said.findIndex(line => line.includes(word));
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(asked);
    }
  });

  test('without tmux the ferrets could not be ended: refused before the question', () => {
    const it = updated();
    it.removeTool('tmux');
    const ran = it.run(['back'], '\n');
    expect(ran.err).toContain('tmux is not there');
    expect(ran.out).not.toContain('Press Enter');
    expect(touched(it.calls())).toEqual([]);
  });

  test('nobody presses Enter: nothing is touched', () => {
    const it = updated();
    const ran = it.run(['back']);
    expect(ran.code).toBe(1);
    expect(touched(it.calls())).toEqual([]);
    expect(it.data()).toBe('new data');
  });

  test('the old version was cleaned from nix: refused before anything is stopped', () => {
    const it = updated();
    it.cleanOldGenerations();
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('was cleaned from Nix');
    expect(touched(it.calls())).toEqual([]);
  });

  test('nix goes back to another version than the one of the copy: the data is not moved', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 0' } });
    const ran = it.run(['back'], '\n');
    expect(ran.code).toBe(1);
    expect(ran.err).toContain('nix did not go back to the version of that copy');
    expect(ran.out).not.toContain('You are back');
    expect(it.data()).toBe('new data');
  });

  test('the rollback fails: the newer data stays where it is and Ferretry runs again', () => {
    const it = updated({ before: { 'nix profile rollback': 'exit 1' } });
    expect(it.run(['back'], '\n').code).toBe(1);
    expect(it.data()).toBe('new data');
    expect(it.running()).toBe(true);
  });
});
