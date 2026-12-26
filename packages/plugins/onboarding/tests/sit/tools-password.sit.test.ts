import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';

setDefaultTimeout(120_000);

/**
 * THE PASSWORD NEVER STAYS (SIT). A REAL `fyd` on an empty `FY_HOME`, with a stand-in `sudo` (it asks for a password, takes ONE line from
 * stdin, says what a real sudo says when it is wrong, and, when it is right, waits a moment so the child can be looked at) and a stand-in
 * `apt-get` (only so the machine has a package manager). No real package is ever installed.
 *
 * A MARKER password is typed; then the test looks everywhere a password could be left: the child's own `/proc` entries while it
 * runs (arguments, environment), the whole home, the daemon's log and the answers.
 */
const MARKER = 'MARKER-pw-7f3a91c2';
let daemon: FreshDaemon;
let pidFile = '';

/** Every file under a folder, as bytes (a binary store counts too). */
async function everything(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await everything(full)));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ withoutClaude: true });
  pidFile = path.join(daemon.root, 'fake-sudo.pid');
  await writeFile(path.join(daemon.bin, 'apt-get'), '#!/bin/sh\nexit 0\n');
  await chmod(path.join(daemon.bin, 'apt-get'), 0o755);
  // `sudo -n -k true` (the question) says it would ask (exit 1); `sudo -k -S -p '' -- /bin/sh -c <script>` reads one line.
  await writeFile(
    path.join(daemon.bin, 'sudo'),
    `#!/bin/sh
if [ "$1" = "-n" ]; then exit 1; fi
read pw
if [ "$pw" != "${MARKER}" ]; then
  echo "Sorry, try again." >&2
  echo "sudo: 1 incorrect password attempt" >&2
  exit 1
fi
echo $$ > "${pidFile}"
echo "@@begin"
sleep 4
echo "@@end"
`,
  );
  await chmod(path.join(daemon.bin, 'sudo'), 0o755);
});
afterAll(async () => {
  await daemon?.stop();
});

describe('a marker password through a real daemon and a real child', () => {
  it('the view says the field is there; a wrong password is counted; the right one runs, and the marker is NOWHERE it should not be', async () => {
    const view = await daemon.call('GET', '/v1/onboarding/tools');
    expect(view.status).toBe(200);
    expect(view.json.password).toBeDefined();
    expect(JSON.stringify(view.json)).not.toContain(MARKER);

    const wrong = await daemon.call('POST', '/v1/onboarding/tools/install', { tools: ['tmux'], password: 'not-it' });
    expect(wrong.status).toBe(200);
    let job = wrong.json;
    for (let i = 0; i < 100 && job.state !== 'finished'; i += 1) {
      await Bun.sleep(100);
      job = (await daemon.call('GET', '/v1/onboarding/tools')).json.job ?? job;
    }
    expect(job.refused).toBe('wrong-password');
    expect(job.triesLeft).toBe(2);

    const right = await daemon.call('POST', '/v1/onboarding/tools/install', { tools: ['tmux'], password: MARKER });
    expect(right.status).toBe(200);
    expect(JSON.stringify(right.json)).not.toContain(MARKER);
    // while the child runs: its own arguments and environment hold no password
    let pid = '';
    for (let i = 0; i < 50 && pid === ''; i += 1) {
      pid = (await readFile(pidFile, 'utf8').catch(() => '')).trim();
      if (pid === '') await Bun.sleep(100);
    }
    expect(pid).not.toBe('');
    for (const name of ['cmdline', 'environ']) {
      const bytes = await readFile(`/proc/${pid}/${name}`).catch(() => Buffer.alloc(0));
      expect(Buffer.from(bytes).includes(MARKER)).toBe(false);
    }
    const mid = await daemon.call('GET', '/v1/onboarding/tools');
    expect(JSON.stringify(mid.json)).not.toContain(MARKER);
    for (let i = 0; i < 100 && mid.json.job?.state === 'running'; i += 1) await Bun.sleep(100);

    // afterwards: nowhere in the whole home (every file), the daemon's log, or the security log's answer
    for (const file of await everything(daemon.home)) {
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      expect(Buffer.from(bytes).includes(MARKER), file).toBe(false);
    }
    expect(daemon.logs()).not.toContain(MARKER);
    const audit = await daemon.call('GET', '/v1/audit');
    expect(JSON.stringify(audit.json)).not.toContain(MARKER);
  });
});
