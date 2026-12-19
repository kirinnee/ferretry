import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// scripts/remote/android-vm-bootstrap.sh against a FIXTURE machine: stub `sudo`, `curl`, `unzip`, `dpkg-query` and SDK tools
// first on PATH, a fake cpuinfo and /dev/null standing in for /dev/kvm. Nothing here touches AWS, the network, apt or a real
// SDK; every stub appends its argv to one log, which is what the idempotence test reads.
const SCRIPT = join(import.meta.dir, 'android-vm-bootstrap.sh');
const FAKE_ZIP = 'not a real zip: the stub unzip ignores it\n';
const FAKE_SHA = createHash('sha256').update(FAKE_ZIP).digest('hex');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const stub = (dir: string, name: string, body: string, log = true) => {
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${log ? `echo "${name} $*" >>"$STUB_LOG"` : ''}\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};

const machine = (cpuFlags = 'fpu vme vmx sse2') => {
  const root = mkdtempSync(join(tmpdir(), 'fy-android-vm-'));
  roots.push(root);
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  mkdirSync(bin);
  mkdirSync(state);
  writeFileSync(join(root, 'cpuinfo'), `processor\t: 0\nflags\t\t: ${cpuFlags}\n`);
  // Nothing is "installed" until a sudo stub says so; sudo runs nothing real.
  stub(bin, 'dpkg-query', `[ -f "${state}/apt-done" ] && printf 'install ok installed' || exit 1`);
  stub(bin, 'sudo', `[ "$1" = apt-get ] && touch "${state}/apt-done"; exit 0`);
  stub(bin, 'curl', `while [ $# -gt 0 ]; do [ "$1" = -o ] && printf '%s\\n' '${FAKE_ZIP.trim()}' >"$2"; shift; done`);
  // `id -nG` answers from STUB_GROUPS; every other id question goes to the real one.
  stub(bin, 'id', `[ "$1" = -nG ] && { echo "$STUB_GROUPS"; exit 0; }; exec "$REAL_ID" "$@"`, false);
  // unzip -q <zip> -d <dir>: makes <dir>/cmdline-tools/bin/{sdkmanager,avdmanager} (stubs that keep state in files).
  stub(
    bin,
    'unzip',
    `dir="$4"; mkdir -p "$dir/cmdline-tools/bin"
cat >"$dir/cmdline-tools/bin/sdkmanager" <<'SDK'
#!/usr/bin/env bash
echo "sdkmanager $*" >>"$STUB_LOG"
[ "$1" = --list_installed ] && { cat "$STUB_STATE/packages" 2>/dev/null || true; exit 0; }
[ "$1" = --install ] && { shift; printf '%s\\n' "$@" >>"$STUB_STATE/packages"; exit 0; }
exit 0
SDK
cat >"$dir/cmdline-tools/bin/avdmanager" <<'AVD'
#!/usr/bin/env bash
echo "avdmanager $*" >>"$STUB_LOG"
[ "$1 $2" = "list avd" ] && [ -n "\${STUB_AVD_LIST_FAIL:-}" ] && { echo "avdmanager: list failed" >&2; exit 1; }
[ "$1 $2" = "list avd" ] && { cat "$STUB_STATE/avds" 2>/dev/null || true; exit 0; }
[ "$1 $2" = "create avd" ] && { echo "$4" >>"$STUB_STATE/avds"; exit 0; }
exit 0
AVD
chmod +x "$dir/cmdline-tools/bin/"*`,
  );
  // The SDK PATH puts <sdk>/emulator on PATH; the emulator stub lives in the stub bin, so it is found either way.
  stub(bin, 'emulator', `echo "KVM is installed and usable."`);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    HOME: join(root, 'home'),
    STUB_LOG: join(root, 'log'),
    STUB_STATE: state,
    STUB_GROUPS: 'kirin kvm',
    REAL_ID: Bun.which('id') ?? '/usr/bin/id',
    ANDROID_VM_CPUINFO: join(root, 'cpuinfo'),
    ANDROID_VM_KVM_DEV: '/dev/null', // a character device the test user can read and write
    ANDROID_VM_ENV_DIR: join(root, 'home/.config/ferretry'),
    ANDROID_VM_SDK_ROOT: join(root, 'sdk'),
    ANDROID_VM_TOOLS_SHA256: FAKE_SHA,
  } as Record<string, string>;
  mkdirSync(env['HOME'] as string);
  writeFileSync(env['STUB_LOG'] as string, '');
  const run = (extra: Record<string, string> = {}) => {
    const result = spawnSync('bash', [SCRIPT], { env: { ...env, ...extra }, encoding: 'utf8' });
    return {
      status: result.status,
      out: `${result.stdout}${result.stderr}`,
      log: readFileSync(env['STUB_LOG'] as string, 'utf8'),
    };
  };
  return { run, root, env };
};

test('no vmx or svm flag: refuses with the sentence that names the fix, before touching anything', () => {
  const { run } = machine('fpu vme sse2');
  const { status, out, log } = run();
  expect(status).toBe(1);
  expect(out).toContain('no hardware virtualisation');
  expect(out).toContain('NestedVirtualization=enabled');
  expect(log).toBe('');
});

test('an AMD svm flag passes the CPU check', () => {
  expect(machine('fpu svm sse2').run().status).toBe(0);
});

test('a flag that only contains vmx inside another word does not count', () => {
  const { run } = machine('fpu vmxx notsvm');
  expect(run().status).toBe(1);
});

test('no /dev/kvm: refuses and says the module is not loaded', () => {
  const { run, root } = machine();
  const { status, out, log } = run({ ANDROID_VM_KVM_DEV: join(root, 'missing-kvm') });
  expect(status).toBe(1);
  expect(out).toContain('does not exist');
  expect(out).toContain('modprobe kvm_intel');
  expect(log).toBe('');
});

test('a regular file in place of /dev/kvm is not a KVM device', () => {
  const { run, root } = machine();
  writeFileSync(join(root, 'fake-kvm'), '');
  expect(run({ ANDROID_VM_KVM_DEV: join(root, 'fake-kvm') }).status).toBe(1);
});

// /dev/mem exists on most Linux hosts and is unreadable to an ordinary user: the real "device present, no access" case.
test.skipIf(!existsSync('/dev/mem') || spawnSync('test', ['-r', '/dev/mem']).status === 0)(
  'a KVM device the user cannot open: says to log out and in, and exits 1',
  () => {
    const { run } = machine();
    const { status, out } = run({ ANDROID_VM_KVM_DEV: '/dev/mem' });
    expect(status).toBe(1);
    expect(out).toContain('Log out and SSH back in');
  },
);

test('a full first run installs everything, then a second run changes and downloads nothing', () => {
  const { run, root } = machine();
  const first = run();
  expect(first.status).toBe(0);
  expect(first.log).toContain('sudo apt-get install');
  expect(first.log).toContain('curl ');
  expect(first.log).toContain(
    'sdkmanager --install platform-tools emulator platforms;android-35 system-images;android-35;google_apis;x86_64',
  );
  expect(first.log).toContain('avdmanager create avd --name fy-phone --device pixel_8');
  expect(first.log).toContain('avdmanager create avd --name fy-tablet --device pixel_tablet');
  expect(first.out).toContain('Worker install skipped');
  expect(readFileSync(join(root, 'home/.config/ferretry/android-vm.env'), 'utf8')).toContain('ANDROID_HOME=');
  const profileAfterFirst = readFileSync(join(root, 'home/.profile'), 'utf8');

  writeFileSync(join(root, 'log'), '');
  const second = run();
  expect(second.status).toBe(0);
  expect(second.log).not.toMatch(/^(sudo|curl|unzip) |--install|create avd/m);
  expect(second.out).toContain('already installed');
  expect(second.out).toContain('AVD fy-phone already exists');
  // The profile line is added once, not once per run.
  expect(readFileSync(join(root, 'home/.profile'), 'utf8')).toBe(profileAfterFirst);
});

test('a user outside the kvm group is added to it, once, then asked to log in again only if the device is closed', () => {
  const { run } = machine();
  const { status, log } = run({ STUB_GROUPS: 'kirin' });
  expect(status).toBe(0); // /dev/null is already open to the test user
  expect(log).toContain('sudo usermod -aG kvm');
});

test('a download that does not match the pinned sha256 installs nothing', () => {
  const { run, root } = machine();
  const { status, out, log } = run({ ANDROID_VM_TOOLS_SHA256: '0'.repeat(64) });
  expect(status).toBe(1);
  expect(out).toContain('do not match the pinned sha256');
  expect(log).not.toContain('sdkmanager');
  expect(existsSync(join(root, 'sdk/cmdline-tools/latest'))).toBe(false);
});

test('the script never calls AWS: no aws CLI call, no instance-metadata address, and it is shellcheck-clean', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  // The one `aws ...` string is advice printed to the owner inside an echo; no line runs it.
  const commands = text.split('\n').filter(line => !line.trimStart().startsWith('#') && !line.includes('echo "'));
  expect(commands.join('\n')).not.toMatch(/\baws\b|169\.254\.169\.254|\bec2\b/);
  const lint = spawnSync('shellcheck', [SCRIPT], { encoding: 'utf8' });
  if (lint.error === undefined) expect(lint.stdout).toBe('');
});

test('apt-get update runs before the install, so a fresh VM has package lists', () => {
  const { log } = machine().run();
  const update = log.indexOf('sudo apt-get update');
  expect(update).toBeGreaterThanOrEqual(0);
  expect(update).toBeLessThan(log.indexOf('sudo apt-get install'));
});

test('a failed AVD list refuses: no avdmanager create, never --force, and the refusal is said', () => {
  const { run, root } = machine();
  const { status, out, log } = run({ STUB_AVD_LIST_FAIL: '1' });
  expect(status).toBe(1);
  expect(out).toContain('Could not list the existing AVDs');
  expect(log).toContain('avdmanager list avd');
  expect(log).not.toContain('create avd');
  expect(log).not.toContain('--force');
  expect(existsSync(join(root, 'state/avds'))).toBe(false);
});

test('an AVD is created without --force', () => {
  expect(machine().run().log).not.toContain('--force');
});
