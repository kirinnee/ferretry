import { describe, expect, test } from 'bun:test';
import { lookAtNix, type NixProbe } from '../../../daemon/lib/nix-look.ts';

const empty: NixProbe = {
  platform: 'linux',
  arch: 'x64',
  systemd: true,
  nixos: false,
  nixDir: false,
  nixAnswers: undefined,
  note: undefined,
  freeBytes: 50_000_000_000,
  chromeMissing: true,
  chosen: undefined,
};
const look = (over: Partial<NixProbe>) => lookAtNix({ ...empty, ...over });

describe('the look at Nix: each row of the design table', () => {
  test('an ordinary empty Ubuntu fits and uses Nix', () => {
    const got = look({});
    expect(got).toMatchObject({ there: false, ours: false, fits: true, way: 'nix' });
    expect(got.reason).toBeUndefined();
    expect(got.half).toBeUndefined();
  });

  test('no systemd: the sentence, and apt', () => {
    expect(look({ systemd: false })).toMatchObject({
      fits: false,
      reason: 'Nix needs systemd, which this computer does not run.',
      way: 'system',
    });
  });

  test('too little room: 2.5 GB when Chrome is missing too, else 1 GB', () => {
    expect(look({ freeBytes: 2_100_000_000 }).reason).toBe('This needs about 2.5 GB and only 2.1 GB are free.');
    expect(look({ freeBytes: 2_100_000_000, chromeMissing: false }).fits).toBe(true);
    expect(look({ freeBytes: 900_000_000, chromeMissing: false }).reason).toBe(
      'This needs about 1 GB and only 0.9 GB are free.',
    );
    expect(look({ freeBytes: undefined }).fits).toBe(true);
  });

  test('an Intel Mac has no installer; an Apple silicon Mac fits but is NOT chosen by itself', () => {
    expect(look({ platform: 'darwin', arch: 'x64', systemd: false }).reason).toBe('Nix has no installer for this Mac.');
    const mac = look({ platform: 'darwin', arch: 'arm64', systemd: false });
    expect(mac).toMatchObject({ fits: true, way: 'system' });
    expect(look({ platform: 'darwin', arch: 'arm64', systemd: false, chosen: 'nix' }).way).toBe('nix');
  });

  test('NixOS: not installed over', () => {
    expect(look({ nixos: true, nixDir: true }).fits).toBe(false);
  });

  test('Nix there already (answers as the person): never the installer, the way is nix, ours only with our note', () => {
    expect(look({ nixDir: true, nixAnswers: '2.31.0' })).toMatchObject({
      there: true,
      ours: false,
      fits: true,
      way: 'nix',
      version: '2.31.0',
    });
    expect(look({ nixDir: true, nixAnswers: '2.36.1', note: 'done' }).ours).toBe(true);
    // there, no systemd and little room: still there
    expect(look({ nixDir: true, nixAnswers: '2.31.0', systemd: false, freeBytes: 1 }).fits).toBe(true);
  });

  test('a /nix that does not answer is half, with whether our note says we began; never a way for the installer', () => {
    const half = look({ nixDir: true, note: 'began' });
    expect(half).toMatchObject({ there: false, half: { began: true }, fits: false, way: 'system' });
    expect(half.reason).toBe('Nix is half installed on this computer.');
    expect(look({ nixDir: true }).half).toEqual({ began: false });
    // a false note without a /nix is only words: nothing is half
    expect(look({ note: 'began' }).half).toBeUndefined();
  });

  test("the person's own choice wins over the default, but never makes Nix where it cannot be", () => {
    expect(look({ chosen: 'system' })).toMatchObject({ way: 'system', chosen: 'system' });
    expect(look({ systemd: false, chosen: 'nix' }).way).toBe('system');
    expect(look({ nixDir: true, nixAnswers: '2.31.0', chosen: 'system' }).way).toBe('system');
  });
});

describe('the page looks at what is there and never believes our note', () => {
  test('a note that says done, with no /nix: nothing is there and nothing is half', () => {
    expect(look({ note: 'done' })).toMatchObject({ there: false, ours: false });
    expect(look({ note: 'done' }).half).toBeUndefined();
  });
  test('a Nix that answers with no note at all (the note went back with the state): it is there, and not ours', () => {
    expect(look({ nixDir: true, nixAnswers: '2.36.1' })).toMatchObject({ there: true, ours: false });
  });
});
