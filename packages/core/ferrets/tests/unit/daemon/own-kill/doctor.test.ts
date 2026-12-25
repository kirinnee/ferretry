import { describe, expect, it } from 'bun:test';
import type { DoctorFinding } from '@ferretry/kernel/contract';
import { ownKillDoctor } from '../../../../daemon/lib/own-kill/doctor.ts';

async function rowOf(ports: Parameters<typeof ownKillDoctor>[0]): Promise<DoctorFinding> {
  const found = await ownKillDoctor(ports)();
  if (found === undefined) throw new Error('the row gave no finding');
  return found;
}

const FOLDER = '/home/u/.ferretry/state/agent-homes/own-kill';

describe('the own-kill doctor row', () => {
  it('is ok, and says what stays true, when the files are in place', async () => {
    const finding = await rowOf({ onLinux: () => true, limitsOn: async () => true, folder: async () => FOLDER });
    expect(finding).toEqual({
      state: 'ok',
      detail:
        "Every ferret finds Ferretry's own pkill and killall first. Under Claude that holds in a new shell, a script and a task runner too, also behind a Nix wrapper or direnv. Where a start file or a program builds PATH from nothing, the real ones can come first again: bash -l, nix develop -c, direnv exec, and Codex.",
    });
  });

  it('is ok when limits cannot be told (the default is on)', async () => {
    const finding = await rowOf({ onLinux: () => true, limitsOn: async () => undefined, folder: async () => FOLDER });
    expect(finding.state).toBe('ok');
    expect(finding.notApplicable).toBeUndefined();
  });

  it('warns, with the reason and what to do, when the folder is not private or a file cannot be written', async () => {
    const finding = await rowOf({ onLinux: () => true, limitsOn: async () => true, folder: async () => undefined });
    expect(finding.state).toBe('warn');
    expect(finding.detail).toContain('could not be put in place');
    expect(finding.fix).toContain('state/agent-homes/own-kill');
    expect(finding.fix).toContain('mode 700');
  });

  it('is not applicable without a slice of its own (limits off), and does not even look at the folder', async () => {
    let looked = false;
    const finding = await rowOf({
      onLinux: () => true,
      limitsOn: async () => false,
      folder: async () => {
        looked = true;
        return FOLDER;
      },
    });
    expect(finding).toMatchObject({ state: 'ok', notApplicable: true });
    expect(looked).toBe(false);
  });

  it('is not applicable on a computer that is not Linux, and says why, without looking at the limits or the folder', async () => {
    let looked = false;
    const finding = await rowOf({
      onLinux: () => false,
      limitsOn: async () => {
        looked = true;
        return true;
      },
      folder: async () => {
        looked = true;
        return FOLDER;
      },
    });
    expect(finding).toEqual({
      state: 'ok',
      notApplicable: true,
      detail: 'only on Linux: a ferret has no group of its own here, so they send nothing',
    });
    expect(looked).toBe(false);
  });
});
