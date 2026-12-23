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
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect(await rig.landed(started.id)).toBe(true);
  });

  it('a shell that holds only its own folders: the ferret starts, finds the ferret’s fy and the tool server, and says it is done', async () => {
    const started = await rig.startOn('shell-plain');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    const folders = (seen.PATH ?? '').split(':');
    expect(folders.indexOf(rig.folderOf('shell-plain')), seen.PATH).toBeGreaterThanOrEqual(0);
    expect(folders).toContain(rig.daemon.bin);
    // The ferret's own client: the launcher in its session folder, which reaches the daemon's `fy` (the signal below proves it).
    expect(seen.FY).toMatch(/\/bin\/fy$/u);
    expect(seen.FY).not.toBe(path.join(rig.folderOf('shell-plain'), 'fy'));
    expect(seen.TOOLS).toBe(seen.FY);
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect(await rig.landed(started.id)).toBe(true);
  });

  it('a shell with its own tmux: the daemon still starts tmux itself, so the shell’s is never the server', async () => {
    const started = await rig.startOn('shell-tmux');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    expect(await Bun.file(rig.usedMarker('shell-tmux', 'tmux')).exists()).toBe(false);
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
  });

  it('a shell that brings a program named fy: the ferret’s own fy wins, every other tool stays the shell’s', async () => {
    const started = await rig.startOn('shell-fy');
    expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-1500)}`).toBe(201);
    const seen = await rig.probed(started.id);
    expect(seen.FY).not.toBe(path.join(rig.folderOf('shell-fy'), 'fy'));
    expect(seen.SIGNAL_RC, seen.SIGNAL_OUT).toBe('0');
    expect((seen.PATH ?? '').split(':')).toContain(rig.folderOf('shell-fy'));
    expect(await rig.landed(started.id)).toBe(true);
  });
});
