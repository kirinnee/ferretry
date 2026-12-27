import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolId } from '../../../contract/index.ts';
import { NIX_INSTALLERS, nixpkgsAddress } from '../../../daemon/lib/nix-pin.ts';
import {
  fromOf,
  NIX_SEARCH_PATH,
  NIX_SWITCHES,
  nixCarries,
  nixLinesOf,
  nixIdsOf,
  personScriptFor,
  quoted,
  rootScriptFor,
} from '../../../daemon/lib/nix-recipes.ts';

const installer = NIX_INSTALLERS['linux-x64'];
const FILE = '/home/anna/.ferretry/nix/download/nix-installer-x86_64-linux';
const root = (over: Partial<Parameters<typeof rootScriptFor>[0]> = {}) =>
  rootScriptFor({ manager: 'apt', ids: ['tmux', 'git', 'chrome'], nix: true, downloaded: FILE, installer, ...over }) ??
  '';
const at = (text: string, needle: string): number => {
  const i = text.indexOf(needle);
  expect(i).toBeGreaterThanOrEqual(0);
  return i;
};

describe('which tools Nix carries', () => {
  test('tmux, git (the small build), the sign-in window, fonts, gh and jq; never Chrome', () => {
    expect(nixIdsOf(['chrome', 'jq', 'tmux', 'git', 'x11', 'fonts', 'gh'])).toEqual([
      'tmux',
      'git',
      'x11',
      'fonts',
      'gh',
      'jq',
    ]);
    expect(nixCarries('chrome')).toBe(false);
    expect(nixCarries('cloudflared')).toBe(false);
  });

  test('where each program comes from under each way', () => {
    expect(fromOf('tmux', 'apt')).toEqual({ nix: 'nix', system: 'apt' });
    expect(fromOf('chrome', 'apt')).toEqual({ nix: 'google', system: 'google' });
    expect(fromOf('chrome', 'dnf')).toEqual({ nix: 'google', system: 'google' });
    expect(fromOf('chrome', 'none')).toEqual({ nix: 'nix' });
    expect(fromOf('fonts', 'none')).toEqual({ nix: 'nix' });
    expect(fromOf('gh', 'brew')).toEqual({ nix: 'nix', system: 'brew' });
  });
});

describe('the root text', () => {
  test('sets its own PATH, takes the lock first and never runs anything from the home or the new profile', () => {
    const text = root();
    expect(text).toContain('PATH=/usr/sbin:/usr/bin:/sbin:/bin');
    expect(at(text, 'flock -n 9')).toBeLessThan(at(text, 'nixgo()'));
    expect(at(text, 'flock -n 9')).toBeLessThan(at(text, '$apt update'));
    expect(at(text, "echo '@@begin'")).toBeLessThan(at(text, 'flock -n 9'));
    expect(text).not.toContain('.nix-profile');
    expect(text).not.toContain('/home/anna/.ferretry/nix/now');
  });

  test('root looks itself at the START, before the installer: /nix, NixOS, systemd; then no installer', () => {
    const text = root();
    const look = at(text, 'if [ -e /nix ] || [ -L /nix ]');
    expect(look).toBeGreaterThan(at(text, 'nixgo()'));
    expect(text.slice(look)).toContain('left-out there');
    expect(text.slice(look)).toContain('/etc/NIXOS');
    expect(text.slice(look)).toContain('/run/systemd/system');
    // the installer is run only from nixgo, which the look reaches only when none of the three said no
    expect(text.indexOf('nixgo; fi')).toBeGreaterThan(look);
  });

  test('the file is COPIED (ordinary file, no link, at most the known bytes) and checked THERE, then the copy runs', () => {
    const text = root();
    expect(text).toContain(`[ -f '${FILE}' ] && [ ! -L '${FILE}' ]`);
    expect(text).toContain(`head -c ${installer.bytes + 1} <'${FILE}'`);
    expect(text).toContain(`-eq ${installer.bytes}`);
    expect(text).toContain(`= ${installer.sha256}`);
    expect(at(text, 'sha256sum "$f"')).toBeLessThan(at(text, '"$f" install linux --no-confirm'));
    expect(text).not.toContain(`install linux --no-confirm </dev/null >/dev/null 2>&1 ${FILE}`);
    // the file named by the daemon is never the one that runs
    expect(text).not.toMatch(new RegExp(`'${FILE}' install`));
  });

  test('NEVER trusted-users and no extra settings; stdin closed; the installer is tried once more in the same run', () => {
    const text = root();
    expect(text).not.toMatch(/trusted-users|extra-conf|--nix-extra-conf|--extra-conf/u);
    expect(text.match(/"\$f" install linux --no-confirm <\/dev\/null/gu)?.length).toBe(2);
    expect(text).toContain('exec </dev/null');
  });

  test("clean-up only inside the branch where THIS run saw no /nix; by receipt the installer's own uninstall; else a guarded delete", () => {
    const text = root();
    const nixgo = text.slice(at(text, 'nixgo()'), text.lastIndexOf('if [ -e /nix ] || [ -L /nix ]; then echo'));
    expect(nixgo).toContain('"$f" uninstall --no-confirm');
    expect(nixgo).toContain('[ -e /nix/receipt.json ]');
    expect(nixgo).toContain('[ ! -e /nix/var/nix/db/db.sqlite ]');
    expect(nixgo).toContain('[ -d /nix ] && [ ! -L /nix ]');
    expect(nixgo).toContain('/proc/self/mountinfo');
    expect(nixgo).toContain('rm -rf --one-file-system /nix');
    // not one deletion of /nix outside nixgo
    const outside = text.replace(nixgo, '');
    expect(outside).not.toContain('rm -rf --one-file-system /nix');
    expect(outside).not.toContain('uninstall');
  });

  test('red: everything by the system manager in the same run, with a marker that carries the reason word', () => {
    const text = root();
    const tail = text.slice(at(text, 'nixgo; fi'));
    expect(tail).toContain('if [ -n "$nixok" ]; then');
    expect(tail).toContain('else');
    expect(tail).toContain('one tmux $apt install -y tmux');
    expect(text).toMatch(/echo "@@nix left-out (sha|installer)"/u);
    expect(text).toContain('echo "@@nix ready"');
  });

  test("green: only what Nix does not carry is left to the system manager (Chrome, with Google's own source)", () => {
    const text = root();
    const green = text.slice(at(text, 'if [ -n "$nixok" ]; then'), at(text, '\nelse\n'));
    expect(green).toContain('one chrome chrome');
    expect(green).not.toContain('install -y tmux');
    expect(green).not.toContain('install -y git');
  });

  test('without Nix (way system) there is no Nix block at all, but the lock still is', () => {
    const text = root({ nix: false });
    expect(text).not.toContain('nixgo');
    expect(text).not.toContain('/nix');
    expect(text).toContain('flock -n 9');
    expect(text).toContain('one tmux $apt install -y tmux');
  });

  test('dnf: the same shape', () => {
    const text = root({ manager: 'dnf' });
    expect(text).toContain('nixgo()');
    expect(text).toContain('one tmux dnf install -y tmux');
  });

  test('a path with anything but plain characters is refused, never put in text', () => {
    expect(() => root({ downloaded: "/tmp/x'; rm -rf /; '" })).toThrow();
    expect(() => quoted('/tmp/a b')).toThrow();
    expect(quoted('/tmp/ok-1.2_x')).toBe("'/tmp/ok-1.2_x'");
  });

  test('nothing to run as root = no text', () => {
    expect(rootScriptFor({ manager: 'apt', ids: [], nix: true, downloaded: FILE, installer })).toBeUndefined();
  });
});

describe('the person text', () => {
  const text = personScriptFor('/home/anna/.ferretry', ['tmux', 'git', 'fonts']) ?? '';

  test('no root, a path of its own, and every Nix call carries the switches for the new commands', () => {
    expect(text).not.toMatch(/sudo|--no-confirm/u);
    expect(text).toContain(`PATH="${NIX_SEARCH_PATH}:/usr/bin:/bin"`);
    expect(NIX_SEARCH_PATH).toContain('/run/current-system/sw/bin');
    // "add" is not in an older Nix; "install" works in every one
    expect(text).not.toContain('profile add');
    const calls = text.split('\n').filter(line => line.includes(' profile install '));
    expect(calls.length).toBe(3);
    for (const call of calls) expect(call).toContain(`nix ${NIX_SWITCHES} profile install --profile "$P"`);
    expect(NIX_SWITCHES).toContain('nix-command flakes');
  });

  test('the pinned list with its hash, tmux first and alone, the small git, never upgrade, never both gits', () => {
    expect(text).toContain(nixpkgsAddress());
    expect(text.indexOf('one tmux')).toBeLessThan(text.indexOf('one git'));
    expect(text).toContain('#gitMinimal');
    expect(text).not.toContain("#git'");
    expect(text).not.toMatch(/profile upgrade|profile add/u);
  });

  test('each program is asked before the link is switched; the first call is tried once more', () => {
    expect(text).toContain('twice() { "$@" || "$@"; }');
    expect(text).toContain('@@answers tmux');
    expect(text).toContain('@@answers git');
    expect(text).toContain('@@answers fonts');
    expect(text.indexOf('@@answers tmux')).toBeGreaterThan(text.indexOf('one fonts'));
    expect(text.indexOf("echo '@@built'")).toBeGreaterThan(text.indexOf('@@answers fonts'));
  });

  test('nothing Nix carries = no text; the profile is one folder per pin', () => {
    expect(personScriptFor('/h/.ferretry', ['chrome'])).toBeUndefined();
    expect(text).toMatch(/P='\/home\/anna\/\.ferretry\/nix\/[0-9a-f]{12}\/profile'/u);
  });
});

describe('the limit around each program (real sh, a stand-in nix)', () => {
  const run = (nixBody: string, ids: readonly ToolId[], limit: number) => {
    const home = mkdtempSync(join(tmpdir(), 'nixlimit-'));
    const bin = join(home, '.nix-profile/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'nix'), `#!/bin/sh\necho x >> "${home}/calls"\n${nixBody}\n`);
    chmodSync(join(bin, 'nix'), 0o755);
    const text = personScriptFor(`${home}/.ferretry`, ids, limit) ?? '';
    const started = Date.now();
    const got = Bun.spawnSync(['sh', '-c', text], { env: { PATH: '/usr/bin:/bin', HOME: home }, timeout: 60_000 });
    const calls = existsSync(join(home, 'calls'))
      ? readFileSync(join(home, 'calls'), 'utf8').split('\n').filter(Boolean).length
      : 0;
    return { out: got.stdout.toString(), calls, seconds: (Date.now() - started) / 1000 };
  };

  test('a nix that hangs ends at the limit, is not tried twice, says timeout, and the rest are named at once', () => {
    const got = run('sleep 300', ['tmux', 'git'], 2);
    expect(got.seconds).toBeLessThan(30);
    expect(got.calls).toBe(1);
    expect(got.out).toContain('@@timeout tmux');
    expect(got.out).toContain('@@failed tmux');
    expect(got.out).toContain('@@timeout git');
    expect(got.out).toContain('@@end');
  });

  test('a nix that fails at once is tried twice, as before, and says no timeout', () => {
    const got = run('exit 1', ['tmux'], 30);
    expect(got.calls).toBe(2);
    expect(got.out).toContain('@@failed tmux');
    expect(got.out).not.toContain('@@timeout');
  });

  test('every install carries "build nothing" and a connect timeout, and the text shown is the text run', () => {
    expect(nixLinesOf('tmux')?.join('\n')).toContain('--max-jobs 0 --option connect-timeout 15');
  });
});
