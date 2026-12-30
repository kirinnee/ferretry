import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import path from 'node:path';
import { nixInstalled, type ProjectShellRig, startProjectShellRig } from '../support/project-shell-rig.ts';

setDefaultTimeout(240_000);

/**
 * A FERRET ON A RUNTIME WITH A BUILT PROJECT SHELL (SIT). A real `fyd`, a real private tmux, the repository's fake `claude`
 * (wrapped, so the pane says what it can see) and a real `fy` on the daemon's own PATH (`../support/project-shell-rig.ts`). The
 * shell's PATH holds only its own folder, as a real one holds only `/nix/store/…` folders: that is the whole fault.
 *
 * What a ferret with a shell must still have: it STARTS (the daemon starts tmux itself, whatever the shell's PATH holds), the
 * model's tool server command is found, `fy` is the ferret's own, and `fy signal done` lands.
 */
let rig: ProjectShellRig;

beforeAll(async () => {
  if (nixInstalled) rig = await startProjectShellRig({ 'shell-plain': [], 'shell-tmux': ['tmux'], 'shell-fy': ['fy'] });
});

afterAll(async () => {
  await rig?.stop();
});

describe.skipIf(!nixInstalled)('a ferret on a runtime with a built project shell (SIT)', () => {
  it('control: a runtime with no shell starts, finds its own fy and says it is done', async () => {
    const started = await rig.startOn('claude-starter');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    expect(seen.FY).toBe(path.join(rig.daemon.bin, 'fy'));
    expect(seen.DONE, seen.SIGNAL_OUT).toBe('probe');
  });

  it('a done waits for the end of the turn: a command that stands after `fy signal done` still runs, and then the ferret ends', async () => {
    const started = await rig.startOn('claude-starter');
    const seen = await rig.probed(started.id);
    expect(seen.DONE, seen.SIGNAL_OUT).toBe('probe');
    expect(await rig.wentOn(started.id)).toBe(true);
  });

  it('a shell that holds only its own folders: the ferret starts, finds the ferret’s fy and the tool server, and says it is done', async () => {
    const started = await rig.startOn('shell-plain');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    const folders = (seen.PATH ?? '').split(':');
    expect(folders.indexOf(rig.folderOf('shell-plain')), seen.PATH).toBeGreaterThanOrEqual(0);
    expect(folders).toContain(rig.daemon.bin);
    expect(seen.FY).toBe(path.join(rig.daemon.bin, 'fy'));
    expect(seen.TOOLS).toBe(seen.FY);
    expect(seen.DONE, seen.SIGNAL_OUT).toBe('probe');
  });

  it('a shell with its own tmux: the daemon still starts tmux itself, so the shell’s is never the server', async () => {
    const started = await rig.startOn('shell-tmux');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    expect(await Bun.file(rig.usedMarker('shell-tmux', 'tmux')).exists()).toBe(false);
    expect(seen.DONE, seen.SIGNAL_OUT).toBe('probe');
  });

  // DECLARED GAP, not a wish: a shell that brings a program of its OWN named `fy` has it found first (its tools win, the whole
  // point of a shell), so that ferret's `fy signal done` reaches the shell's program, not the daemon. The cure is a folder in
  // front of the shell that holds only the ferret's own client; a launcher file there can not be made executable inside
  // Ferrets' roots without `permissions.setMode` (a contract change), so it is a separate change (fix/project-shell-own-fy).
  // This row pins what is true today, so the day that lands this row turns red and is replaced by "the ferret's own fy wins".
  it('a shell that brings a program named fy: the shell’s is found first (declared gap), and every other tool and the daemon’s folders are still there', async () => {
    const started = await rig.startOn('shell-fy');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    expect(seen.FY).toBe(path.join(rig.folderOf('shell-fy'), 'fy'));
    const folders = (seen.PATH ?? '').split(':');
    expect(folders.indexOf(rig.folderOf('shell-fy'))).toBeLessThan(folders.indexOf(rig.daemon.bin));
    expect(folders).toContain(rig.daemon.bin);
    // Said, not silent: the daemon's own log names the shell that brings its own client (the shell's name, nothing else).
    await rig.logged('a shell brings its own client', 'shell-fy');
    // The shells of the rows above bring none and started before this one, so their lines would stand before it: there is none.
    for (const line of await rig.logged('a shell brings its own client')) expect(line).toContain('shell-fy');
  });
});
