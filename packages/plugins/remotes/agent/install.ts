import { join } from 'node:path';
import root from '../../../../package.json' with { type: 'json' };
import { WORKER_OFFERS, type WorkerOffer } from '../contract/index.ts';
import { WORKER_BIN } from './key-file.ts';

/**
 * `fyw install` / `fyw uninstall`: keep the worker running across logins and reboots as the USER, never as root.
 *
 * Linux gets a systemd USER unit, macOS a LaunchAgent (a login item). Both run as the person who installed them, in their own
 * session manager: nothing here asks for `sudo`, writes outside the person's own home, or runs as another user, and a run as root
 * is refused. Install is idempotent (the same definition, the same result). Uninstall removes only what install wrote: it
 * recognises its own file by a marker line and leaves anything else alone; it never touches the key file or the machine's
 * registration, which are the person's to remove in the app.
 *
 * Everything that touches the machine is a port, so the whole of it is a unit-test table; `main.ts` names the real ones.
 */

const PRODUCT = root.name;
/** The first line of every definition install writes, and the proof uninstall asks for before it removes one. */
const MARKER = `Written by \`${WORKER_BIN} install\`; \`${WORKER_BIN} uninstall\` removes it.`;
export const UNIT_NAME = `${WORKER_BIN}.service`;
export const LAUNCHD_LABEL = `com.${PRODUCT}.${WORKER_BIN}`;

/** The exit status of a deliberate, final stop (removed, replaced, unusable key): the unit must not restart on it. */
export const EXIT_FINAL = 78;
/** How many seconds an older worker may take to end on a Mac: the system ends it by force after twenty. */
export const OLD_ONE_GONE_S = 25;
/** What `launchctl bootout` ends with where there was nothing to take out ("No such process"). */
const NO_OLD_ONE = 3;

export class InstallRefusal extends Error {
  override readonly name = 'InstallRefusal';
}

export interface InstallPorts {
  readonly platform: string;
  readonly uid: number | undefined;
  readonly home: string;
  /** The absolute command that starts this program (a compiled binary, or the runtime and the script in a source checkout). */
  readonly command: readonly string[];
  /** The few settings the service must carry, from the installing shell's own environment. */
  readonly env: Readonly<Record<string, string>>;
  readonly exec: (
    command: string,
    args: readonly string[],
  ) => Promise<{ readonly code: number; readonly stderr: string }>;
  readonly pause: (ms: number) => Promise<void>;
  readonly read: (path: string) => string | undefined;
  readonly write: (path: string, text: string) => void;
  readonly remove: (path: string) => void;
}

export interface InstallPlan {
  readonly offers: readonly WorkerOffer[];
}

/** `--offer a,b` / `FYW_OFFERS`: what this machine says it can run. One sentence for anything else. */
export function parseOffers(text: string | undefined): readonly WorkerOffer[] {
  const flag = `--offer <${WORKER_OFFERS.join(',')}>`;
  const names = (text ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(name => name !== '');
  if (names.length === 0) throw new InstallRefusal(`Say what this machine can run: ${WORKER_BIN} run ${flag}.`);
  const offers: WorkerOffer[] = [];
  for (const name of names) {
    const known = WORKER_OFFERS.find(offer => offer === name);
    if (known === undefined) throw new InstallRefusal(`"${name}" is not something a worker can run. Use ${flag}.`);
    if (!offers.includes(known)) offers.push(known);
  }
  return offers;
}

const argv = (ports: InstallPorts, plan: InstallPlan): readonly string[] => [
  ...ports.command,
  'run',
  '--offer',
  plan.offers.join(','),
];

/** What the service carries from the installing shell: where the key lives, what to call this machine, and where the Android SDK is (a service does not read the login profile that says so). */
const carried = (ports: InstallPorts): readonly (readonly [string, string])[] =>
  (['FYW_HOME', 'FYW_NAME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT'] as const).flatMap(name => {
    const value = ports.env[name];
    return value === undefined || value === '' ? [] : [[name, value] as const];
  });

const systemdQuote = (word: string): string =>
  `"${word.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`;

/** The systemd USER unit. `Restart=on-failure` brings it back after a crash; {@link EXIT_FINAL} is the one status it must not. */
export function renderSystemdUnit(ports: InstallPorts, plan: InstallPlan): string {
  const env = carried(ports).map(([name, value]) => `Environment=${systemdQuote(`${name}=${value}`)}`);
  return [
    `# ${MARKER}`,
    '[Unit]',
    `Description=${PRODUCT} worker (${WORKER_BIN})`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    `ExecStart=${argv(ports, plan).map(systemdQuote).join(' ')}`,
    ...env,
    'Restart=on-failure',
    'RestartSec=5',
    `RestartPreventExitStatus=${EXIT_FINAL}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

const xml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The LaunchAgent: loaded at login, restarted only after a crash (a clean or final exit stays stopped). */
export function renderLaunchAgent(ports: InstallPorts, plan: InstallPlan): string {
  const log = join(ports.home, 'Library', 'Logs', `${WORKER_BIN}.log`);
  const env = carried(ports).map(([name, value]) => `    <key>${xml(name)}</key><string>${xml(value)}</string>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${MARKER} -->`,
    '<plist version="1.0"><dict>',
    `  <key>Label</key><string>${xml(LAUNCHD_LABEL)}</string>`,
    `  <key>ProgramArguments</key><array>${argv(ports, plan)
      .map(word => `<string>${xml(word)}</string>`)
      .join('')}</array>`,
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><dict><key>Crashed</key><true/></dict>',
    '  <key>ThrottleInterval</key><integer>10</integer>',
    `  <key>StandardOutPath</key><string>${xml(log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(log)}</string>`,
    ...(env.length === 0 ? [] : ['  <key>EnvironmentVariables</key>', '  <dict>', ...env, '  </dict>']),
    '</dict></plist>',
    '',
  ].join('\n');
}

interface Target {
  readonly path: string;
  readonly render: (plan: InstallPlan) => string;
  /** `rewritten`: an unit already on disk was replaced, so a running worker still holds the old offers. */
  readonly start: (rewritten: boolean) => Promise<readonly string[]>;
  readonly stop: () => Promise<void>;
  readonly after: string;
}

function target(ports: InstallPorts): Target {
  const must = async (command: string, args: readonly string[]): Promise<void> => {
    const done = await ports.exec(command, args);
    if (done.code !== 0) {
      throw new InstallRefusal(
        `\`${[command, ...args].join(' ')}\` failed: ${done.stderr.trim() || `exit ${String(done.code)}`}`,
      );
    }
  };
  if (ports.platform === 'linux') {
    const path = join(ports.home, '.config', 'systemd', 'user', UNIT_NAME);
    return {
      path,
      render: plan => renderSystemdUnit(ports, plan),
      start: async rewritten => {
        await must('systemctl', ['--user', 'daemon-reload']);
        await must('systemctl', ['--user', 'enable', '--now', UNIT_NAME]);
        // `enable --now` leaves a running unit alone, so new offers would wait for a reboot.
        if (rewritten) await must('systemctl', ['--user', 'restart', UNIT_NAME]);
        return [];
      },
      stop: async () => {
        await ports.exec('systemctl', ['--user', 'disable', '--now', UNIT_NAME]);
        await ports.exec('systemctl', ['--user', 'daemon-reload']);
      },
      after: `To keep it running when you are logged out, run: loginctl enable-linger $USER (it may ask for your password; this program never does).`,
    };
  }
  if (ports.platform === 'darwin') {
    const path = join(ports.home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    const domain = `gui/${String(ports.uid)}`;
    return {
      path,
      render: plan => renderLaunchAgent(ports, plan),
      start: async () => {
        const before = await ports.exec('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`]);
        // An older one may still be ending, whatever else the answer was, and a new one is refused until it is gone.
        for (let tries = before.code === NO_OLD_ONE ? 0 : OLD_ONE_GONE_S; tries > 0; tries -= 1) {
          if ((await ports.exec('launchctl', ['bootstrap', domain, path])).code === 0) return [];
          await ports.pause(1_000);
        }
        await must('launchctl', ['bootstrap', domain, path]);
        return [];
      },
      stop: async () => void (await ports.exec('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`])),
      after: 'It starts each time you log in.',
    };
  }
  throw new InstallRefusal(
    `${WORKER_BIN} can keep itself running on Linux (systemd) and macOS (a login item), not on ${ports.platform}.`,
  );
}

function asUser(ports: InstallPorts): void {
  if (ports.uid === 0) {
    throw new InstallRefusal(
      `${WORKER_BIN} runs as you, never as root. Run this again as your own user, without sudo.`,
    );
  }
}

export async function install(ports: InstallPorts, plan: InstallPlan): Promise<string> {
  asUser(ports);
  const where = target(ports);
  const text = where.render(plan);
  const before = ports.read(where.path);
  if (before !== text) ports.write(where.path, text);
  await where.start(before !== undefined && before !== text);
  return `Installed: ${where.path}. ${where.after}`;
}

export async function uninstall(ports: InstallPorts): Promise<string> {
  asUser(ports);
  const where = target(ports);
  const existing = ports.read(where.path);
  if (existing === undefined) return `Nothing to remove: ${where.path} does not exist.`;
  if (!existing.includes(MARKER)) {
    return `${where.path} was not written by ${WORKER_BIN} install, so it was left alone.`;
  }
  await where.stop();
  ports.remove(where.path);
  return `Removed ${where.path}. The key and this machine's registration are untouched: remove the machine in the app to forget it.`;
}
