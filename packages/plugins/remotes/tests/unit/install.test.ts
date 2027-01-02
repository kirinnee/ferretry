import { describe, expect, test } from 'bun:test';
import {
  EXIT_FINAL,
  LAUNCHD_LABEL,
  OLD_ONE_GONE_S,
  UNIT_NAME,
  InstallRefusal,
  install,
  parseOffers,
  renderLaunchAgent,
  renderSystemdUnit,
  uninstall,
  type InstallPorts,
} from '../../agent/install.ts';
import { WORKER_BIN } from '../../agent/key-file.ts';

function machine(over: Partial<InstallPorts> = {}) {
  const files = new Map<string, string>();
  const commands: string[] = [];
  const ports: InstallPorts = {
    platform: 'linux',
    uid: 1000,
    home: '/home/kit',
    command: [`/usr/local/bin/${WORKER_BIN}`],
    env: {},
    exec: async (command, args) => {
      commands.push([command, ...args].join(' '));
      return { code: 0, stderr: '' };
    },
    pause: async () => undefined,
    read: path => files.get(path),
    write: (path, text) => void files.set(path, text),
    remove: path => void files.delete(path),
    ...over,
  };
  return { ports, files, commands };
}
const plan = { offers: ['browser'] } as const;
const UNIT = `/home/kit/.config/systemd/user/${UNIT_NAME}`;

describe('the service definitions', () => {
  test('the systemd user unit runs as the user, restarts a crash but never a final stop', () => {
    const text = renderSystemdUnit(
      machine({ env: { FYW_HOME: '/data/my key', FYW_NAME: 'box', ANDROID_HOME: '/opt/android sdk' } }).ports,
      plan,
    );
    expect(text).toContain(`ExecStart="/usr/local/bin/${WORKER_BIN}" "run" "--offer" "browser"`);
    expect(text).toContain('Environment="FYW_HOME=/data/my key"');
    expect(text).toContain('Environment="FYW_NAME=box"');
    // Where the Android SDK is travels with the service: a unit does not read the login profile that says so.
    expect(text).toContain('Environment="ANDROID_HOME=/opt/android sdk"');
    expect(text).toContain('Restart=on-failure');
    expect(text).toContain(`RestartPreventExitStatus=${EXIT_FINAL}`);
    expect(text).toContain('WantedBy=default.target');
    // A user unit: no User=, no system target, nothing that needs root.
    expect(text).not.toMatch(/^User=|multi-user|sudo/mu);
  });

  test('systemd specifiers and variables in a path are escaped, never expanded', () => {
    const text = renderSystemdUnit(machine({ command: ['/opt/50%/a$b "x"'] }).ports, plan);
    expect(text).toContain('ExecStart="/opt/50%%/a$$b \\"x\\""');
  });

  test('the LaunchAgent loads at login, restarts only a crash, and escapes what it embeds', () => {
    const text = renderLaunchAgent(
      machine({ platform: 'darwin', command: ['/Users/a&b/fyw'], env: { FYW_NAME: '<x>' } }).ports,
      plan,
    );
    expect(text).toContain(`<key>Label</key><string>${LAUNCHD_LABEL}</string>`);
    expect(text).toContain('<string>/Users/a&amp;b/fyw</string>');
    expect(text).toContain('<key>RunAtLoad</key><true/>');
    expect(text).toContain('<key>KeepAlive</key><dict><key>Crashed</key><true/></dict>');
    expect(text).toContain('<key>FYW_NAME</key><string>&lt;x&gt;</string>');
    expect(text).not.toContain('UserName');
  });

  test('both names come from the binary and the product, never typed', () => {
    expect(UNIT_NAME).toBe(`${WORKER_BIN}.service`);
    expect(LAUNCHD_LABEL).toBe(`com.ferretry.${WORKER_BIN}`);
  });
});

describe('install and uninstall', () => {
  test('Linux: writes the user unit, reloads and enables it as the user, and is idempotent', async () => {
    const m = machine();
    const said = await install(m.ports, plan);
    expect(said).toContain(UNIT);
    expect(said).toContain('loginctl enable-linger');
    expect(m.commands).toEqual(['systemctl --user daemon-reload', `systemctl --user enable --now ${UNIT_NAME}`]);
    const first = m.files.get(UNIT);
    await install(m.ports, plan);
    expect(m.files.get(UNIT)).toBe(first);
    expect([...m.files.keys()]).toEqual([UNIT]);
    // Nothing ran with sudo or touched a system path.
    expect(m.commands.join('\n')).not.toContain('sudo');
  });

  test('Linux: a re-install with different offers restarts the running unit; an unchanged one does not', async () => {
    const m = machine();
    await install(m.ports, plan);
    const before = m.files.get(UNIT);
    m.commands.length = 0;
    await install(m.ports, plan);
    expect(m.commands.some(c => c.includes('restart'))).toBe(false);
    await install(m.ports, { ...plan, offers: ['ios'] });
    expect(m.files.get(UNIT)).not.toBe(before);
    expect(m.commands.at(-1)).toBe(`systemctl --user restart ${UNIT_NAME}`);
  });

  test("macOS: writes the LaunchAgent and loads it into the user's own domain", async () => {
    const m = machine({ platform: 'darwin', home: '/Users/kit', uid: 501 });
    await install(m.ports, plan);
    expect(m.commands).toEqual([
      `launchctl bootout gui/501/${LAUNCHD_LABEL}`,
      `launchctl bootstrap gui/501 /Users/kit/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`,
    ]);
  });

  /** A Mac whose older worker still ends for the first `refusals` tries. */
  const ending = (refusals: number, takenOut = 0) => {
    const seen = { tries: 0, pauses: [] as number[] };
    const m = machine({
      platform: 'darwin',
      home: '/Users/kit',
      uid: 501,
      pause: async ms => void seen.pauses.push(ms),
      exec: async (_command, [verb]) => {
        if (verb === 'bootout') return { code: takenOut, stderr: '' };
        seen.tries += 1;
        return seen.tries <= refusals ? { code: 5, stderr: 'Bootstrap failed: 5' } : { code: 0, stderr: '' };
      },
    });
    return { m, seen };
  };

  // 36 is "Operation now in progress": the older one is still going.
  test.each([0, 36])('macOS: while the older one still ends (%p), the new one is tried again', async takenOut => {
    const { m, seen } = ending(2, takenOut);
    expect(await install(m.ports, plan)).toStartWith('Installed:');
    expect(seen).toEqual({ tries: 3, pauses: [1_000, 1_000] });
  });

  test('macOS: refused for good is said, at once where there was no older one', async () => {
    const long = ending(Number.POSITIVE_INFINITY);
    await expect(install(long.m.ports, plan)).rejects.toThrow(/Bootstrap failed: 5/u);
    expect(long.seen.pauses).toHaveLength(OLD_ONE_GONE_S);
    const fresh = ending(Number.POSITIVE_INFINITY, 3);
    await expect(install(fresh.m.ports, plan)).rejects.toThrow(/Bootstrap failed: 5/u);
    expect(fresh.seen).toEqual({ tries: 1, pauses: [] });
  });

  test('root is refused on both, before anything is written', async () => {
    for (const platform of ['linux', 'darwin']) {
      const m = machine({ platform, uid: 0 });
      await expect(install(m.ports, plan)).rejects.toThrow(/never as root/u);
      await expect(uninstall(m.ports)).rejects.toThrow(/never as root/u);
      expect(m.files.size + m.commands.length).toBe(0);
    }
  });

  test('another platform, and a service manager that fails, are one sentence each', async () => {
    await expect(install(machine({ platform: 'win32' }).ports, plan)).rejects.toThrow(/Linux \(systemd\) and macOS/u);
    const broken = machine({ exec: async () => ({ code: 1, stderr: 'Failed to connect to bus' }) });
    await expect(install(broken.ports, plan)).rejects.toThrow(/Failed to connect to bus/u);
  });

  test('uninstall removes only what install wrote', async () => {
    const m = machine();
    await install(m.ports, plan);
    m.commands.length = 0;
    expect(await uninstall(m.ports)).toContain('Removed');
    expect(m.files.size).toBe(0);
    expect(m.commands).toEqual([`systemctl --user disable --now ${UNIT_NAME}`, 'systemctl --user daemon-reload']);
    expect(await uninstall(m.ports)).toContain('Nothing to remove');

    const foreign = machine();
    foreign.files.set(UNIT, '[Service]\nExecStart=/bin/true\n');
    expect(await uninstall(foreign.ports)).toContain('was not written by');
    expect(foreign.files.has(UNIT)).toBe(true);
    expect(foreign.commands).toEqual([]);
  });
});

describe('what a worker offers', () => {
  test('is read from a comma list, once each, and a refusal names the flag', () => {
    expect(parseOffers('browser,browser')).toEqual(['browser']);
    expect(() => parseOffers(undefined)).toThrow(
      /Say what this machine can run: .* run --offer <android,ios,ipados,watchos,browser,terminal>/u,
    );
    expect(() => parseOffers('toaster')).toThrow(InstallRefusal);
    expect(() => parseOffers('toaster')).toThrow(/"toaster" is not something a worker can run/u);
  });
});
