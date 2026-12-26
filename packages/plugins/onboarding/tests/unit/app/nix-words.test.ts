import { describe, expect, it } from 'bun:test';
import {
  expressNixLine,
  fromWords,
  leftOutRow,
  nixBox,
  noBoxLine,
  oneLineWords,
  reasonWords,
} from '../../../app/features/host-tools/nix-words.ts';

const fresh = { there: false, ours: false, way: 'nix' } as const;

describe('nix words', () => {
  it('names every reason in one sentence', () => {
    expect(reasonWords('no-systemd')).toBe('Nix needs systemd, which this computer does not run.');
    expect(reasonWords('no-room', 1_200_000_000)).toBe('This needs about 2.5 GB and only 1.2 GB are free.');
    expect(reasonWords('intel-mac')).toBe('Nix has no installer for this Mac.');
  });
  it('says the Express line for a fresh, a present and a left-out Nix', () => {
    expect(expressNixLine(fresh, 'tmux, git and Chrome', 'apt', true)).toBe(
      'Installs Nix, tmux, git and Chrome. A few minutes, 1.5 GB, your computer’s password once.',
    );
    expect(expressNixLine({ ...fresh, there: true }, 'tmux, git and Chrome', 'apt', false)).toBe(
      'Installs tmux, git and Chrome with the Nix on this computer.',
    );
    expect(expressNixLine({ ...fresh, way: 'system', reason: 'no-systemd' }, 'tmux, git and Chrome', 'apt', true)).toBe(
      'Installs tmux, git and Chrome with apt. Needs your computer’s password once.',
    );
  });
  it('has no box where Nix does not fit, one not ticked on a Mac', () => {
    expect(nixBox({ ...fresh, reason: 'no-room' }, 'apt', false)).toBeUndefined();
    expect(nixBox(fresh, 'Homebrew', true)?.ticked).toBe(false);
    expect(nixBox(fresh, 'apt', false)?.ticked).toBe(true);
    expect(noBoxLine('no-systemd', 'apt')).toBe(
      'Uses apt. Nix does not fit here: Nix needs systemd, which this computer does not run.',
    );
  });
  it('says where a row comes from', () => {
    expect(fromWords('chrome', true, 'apt')).toBe('from Google');
    expect(fromWords('git', true, 'apt')).toBe('from Nix');
    expect(fromWords('git', false, 'apt')).toBe('from apt');
    expect(leftOutRow('apt')).toBe('Nix was left out, so we use apt');
    expect(oneLineWords('lab')).toContain('lab');
  });
});
