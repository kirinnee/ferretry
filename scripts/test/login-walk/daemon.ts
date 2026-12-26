/** Real registry, real files/listener/tmux, with only the model program replaced by the existing offline TUI. */
import { appendFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { startDaemon, type StartedDaemon } from '../two-release/daemon.ts';
import { realDaemonRegistry } from '../two-release/real-release.ts';
import {
  fakeHarness,
  plantTalk,
  confirmTalkLogin,
  TALK_FERRET,
} from '../../../packages/app/tests/realworld/bad-network/talk.ts';
import { FULL_DEVICE_GRANTS } from '../../../packages/core/gate/contract/index.ts';
import { WebCryptoSessionCrypto, toBase64Url } from '../../../packages/core/kernel/session.ts';
import { deviceClient } from '../../../packages/plugins/relocate/tests/support/device-client.ts';

export { TALK_FERRET };
export const WITNESS_LEAD = 'mwbn0004-5e55c4ef';
const AT = '2026-01-01T00:00:00.000Z';
const MODEL = 'invented-money-model';
const put = async (home: string, relative: string, body: string) => {
  const path = join(home, relative);
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  await writeFile(path, body, { mode: 0o600 });
};
export async function moneyDaemon() {
  const git = Bun.which('git');
  if (git === null) throw new Error('The money walk needs git.');
  const harness = await fakeHarness();
  const codec = new WebCryptoSessionCrypto();
  const device = await codec.generateDeviceKey();
  const deviceId = `fy_device_id_${'m'.repeat(22)}`;
  let daemonId = '';
  let paired: Awaited<ReturnType<typeof deviceClient>> | undefined;
  const fakeProgram = join(harness.dir, 'claude');
  const program = await readFile(fakeProgram, 'utf8');
  await writeFile(
    fakeProgram,
    program.replace(
      'sid=""',
      'if [ "${1:-}" = "--help" ]; then\n  printf \'%s\\n\' \'--permission-mode <mode> (choices: auto, acceptEdits, bypassPermissions)\'\n  exit 0\nfi\nsid=""',
    ),
  );
  await symlink(git, join(harness.dir, 'git'));
  await symlink(process.execPath, join(harness.dir, 'bun'));
  {
    const dir = new URL('.', import.meta.url).pathname;
    const head = (await readFile(dir + (process.env.WALK_NEWLOOP === '1' ? 'act-nl.sh' : 'act.sh'), 'utf8')).replaceAll('__H__', harness.dir);
    const loop = (await readFile(dir + (process.env.WALK_NEWLOOP === '1' ? 'act-nl-loop.sh' : 'act-loop.sh'), 'utf8')).replaceAll('__H__', harness.dir);
    let now = await readFile(fakeProgram, 'utf8');
    const ready = "printf 'Fake Claude ready\\n> '";
    const typed = "  printf 'working\\n> '";
    if (!now.includes(ready) || !now.includes(typed)) throw new Error('the fake program changed: no anchor for the acts');
    now = now.replace(ready, () => head + ready).replace(typed, () => loop + typed);
    // The made-up claude's loop ends when its sleep is ended (a run that is over must not leave it reading for ever).
    now = now.replace('  typed="$(\n', () => '  sleep 1 || break\n  typed="$(\n');
    if (!now.includes('sleep 1 || break')) throw new Error('the fake program changed: no anchor for the sleep');
    await writeFile(fakeProgram, now);
  }
  const release = { name: 'A', daemon: await realDaemonRegistry() } as never;
  let daemon: StartedDaemon;
  try {
    daemon = await harness.withPath(
      async () =>
        await startDaemon(release, {
          version: '5.0.0',
          workOn: true,
          seed: async home => {
            const identity = JSON.parse(await readFile(join(home, 'state/kernel/identity.json'), 'utf8')) as {
              privateKeyPem: string;
            };
            daemonId = (await codec.importDaemonIdentity(identity.privateKeyPem)).daemonId;
            await put(
              home,
              'state/access/devices.json',
              JSON.stringify({
                format: 1,
                daemonId,
                devices: [
                  {
                    id: deviceId,
                    daemonId,
                    name: 'Synthetic money walk device',
                    platform: 'browser',
                    form: 'phone',
                    unlock: false,
                    createdAt: AT,
                    lastSeenAt: new Date().toISOString(),
                    publicKey: toBase64Url(device.publicKeySpki),
                    grants: FULL_DEVICE_GRANTS,
                  },
                ],
              }),
            );
            await plantTalk(home);
            const lead = JSON.parse(await readFile(join(home, 'state/ferrets', TALK_FERRET, 'ferret.json'), 'utf8'));
            await put(
              home,
              `state/ferrets/${WITNESS_LEAD}/ferret.json`,
              JSON.stringify({ ...lead, id: WITNESS_LEAD, name: 'Cedar lead' }),
            );
            await put(
              home,
              'config/harness-claude-code.yaml',
              `binary: ${JSON.stringify(join(harness.dir, 'claude'))}\npermissionMode: auto\nchannels: false\n`,
            );
            const work = join(home, '..', 'work-talk');
            for (const args of [
              ['init', '--initial-branch=main'],
              [
                '-c',
                'user.name=Money Fixture',
                '-c',
                'user.email=money@example.test',
                'commit',
                '--allow-empty',
                '-m',
                'Initial fixture',
              ],
            ]) {
              const child = Bun.spawn([git, '-C', work, ...args], {
                stdout: 'pipe',
                stderr: 'pipe',
                env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
              });
              if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text());
            }
            await put(home, 'config/runtimes/other.yaml', 'login: talk\nprofile: plain\n');
            if (process.env.WALK_NEWLOOP === '1') await put(home, 'config/plugins.yaml', 'work: on\nplugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n  loops: on\n');
            // The owner's ONLY limit: the LOGIN's daily budget. No loop or project dollar limit.
            await put(home, 'config/usage.yaml', process.env.WALK_TWO === '1' ? 'budgets:\n  talk:\n    daily: { trigger: 0.5, hard: 1.0 }\n  steady:\n    daily: { trigger: 0.5, hard: 1.0 }\n' : 'budgets:\n  talk:\n    daily: { trigger: 0.5, hard: 1.0 }\n');
            // A second login with its own ferret: the control that must work on.
            await put(home, 'config/logins/calm.yaml', `harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: \${secret:BN_TALK_TOKEN}\n`);
            await put(home, 'config/runtimes/calm-rt.yaml', 'login: calm\nprofile: plain\n');
            await put(home, 'config/logins/steady.yaml', `harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: \${secret:BN_TALK_TOKEN}\n`);
            await put(home, 'config/runtimes/steady-rt.yaml', 'login: steady\nprofile: plain\n');
            await put(home, 'config/runtimes/calm-rv.yaml', 'login: calm\nprofile: plain\n');
            await put(
              home,
              'state/usage/pricing.json',
              JSON.stringify({
                format: 1,
                sources: [],
                catalog: [
                  {
                    pricingKey: 'invented-money@2026-01-01',
                    modelId: MODEL,
                    aliases: [],
                    provider: 'anthropic',
                    currency: 'USD',
                    rates: {
                      input: 1_000_000,
                      output: 1_000_000,
                      cachedInput: 100_000,
                      cacheWrite: 1_000_000,
                      cacheWrite5m: null,
                      cacheWrite1h: null,
                      reasoning: null,
                      image: null,
                      tool: null,
                    },
                    source: { kind: 'manual' },
                    validFrom: AT,
                    validThrough: null,
                    verifiedAt: AT,
                    lastSyncedAt: null,
                  },
                ],
              }),
            );
          },
        }),
    );
  } catch (error) {
    await harness.remove();
    throw error;
  }
  await writeFile(join(harness.dir, 'url'), daemon.url);
  const call = async (method: string, path: string, body?: unknown) =>
    await harness.withPath(async () => {
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await daemon.adminToken()}`,
          'content-type': 'application/json',
          'x-fy-request-id': crypto.randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, text, json: () => JSON.parse(text) };
    });
  const appendSpend = async (id: string, micros: number) => {
    const home = join(daemon.home, 'state/claude-code/agent-homes', id);
    const identity = JSON.parse(await readFile(join(home, 'conversation.json'), 'utf8')) as { id: string; cwd: string };
    const folder = join(home, 'projects', identity.cwd.replaceAll(/[^a-zA-Z0-9]/gu, '-'));
    await mkdir(folder, { recursive: true });
    const nonce = crypto.randomUUID();
    const common = { sessionId: identity.id, timestamp: new Date().toISOString() };
    await appendFile(
      join(folder, `${identity.id}.jsonl`),
      [
        JSON.stringify({
          ...common,
          type: 'user',
          uuid: `u-${nonce}`,
          parentUuid: null,
          message: { role: 'user', content: 'Continue the invented check.' },
        }),
        JSON.stringify({
          ...common,
          type: 'assistant',
          uuid: `a-${nonce}`,
          parentUuid: `u-${nonce}`,
          message: {
            id: `msg-${nonce}`,
            role: 'assistant',
            model: MODEL,
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'The invented check ran.' }],
            usage: {
              input_tokens: micros,
              output_tokens: 0,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          },
        }),
      ].join('\n') + '\n',
      { mode: 0o600 },
    );
  };
  return {
    get daemon() {
      return daemon;
    },
    call,
    appendSpend,
    restart: async () => {
      daemon = await harness.withPath(async () => await daemon.restart());
      paired = undefined;
      await writeFile(join(harness.dir, 'url'), daemon.url);
      return daemon.url;
    },
    withPath: harness.withPath,
    harnessDir: harness.dir,
    async person(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      paired ??= await deviceClient(daemon.url, daemonId, deviceId, device.privateKey);
      const response = await paired.request(method, path, body, headers);
      return { status: response.status ?? 0, text: response.body, json: () => JSON.parse(response.body) };
    },
    work: () => join(daemon.home, '..', 'work-talk'),
    confirmLogin: async () => {
      await confirmTalkLogin(call);
      const status = await call('GET', '/v1/config/status');
      for (const held of (status.json().pending ?? []) as { path: string; etag: string }[]) {
        if (held.path !== 'harness-claude-code.yaml') continue;
        const accepted = await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
        if (accepted.status !== 200)
          throw new Error(`Confirming the fake harness: ${accepted.status} ${accepted.text}`);
      }
    },
    async restart(whileDown?: () => Promise<void>) {
      paired?.close();
      paired = undefined;
      daemon = await harness.withPath(async () => await daemon.restart(undefined, whileDown));
      await writeFile(join(harness.dir, 'url'), daemon.url);
    },
    async stop() {
      console.log('Stopping the temporary daemon.');
      paired?.close();
      paired = undefined;
      const watch = setInterval(
        () => console.log('Shutdown step:', daemon.host.trace.at(-1), 'jobs:', daemon.host.jobs.running().join(', ')),
        5000,
      );
      watch.unref();
      try {
        await daemon.stop();
        console.log('Temporary daemon stopped.');
      } finally {
        clearInterval(watch);
        await harness.remove();
        console.log('Temporary fake harness removed.');
      }
    },
    async sql<T>(sql: string): Promise<T[]> {
      const db = new Database(join(daemon.home, 'state/loops/loops.sqlite'), { readonly: true });
      try {
        return db.query(sql).all() as T[];
      } finally {
        db.close();
      }
    },
    async items() {
      const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
      try {
        return db.query("SELECT id,title,why,context,state FROM asks WHERE raise_key LIKE 'loops.money:%'").all() as {
          id: number;
          title: string;
          why: string;
          context: string;
          state: string;
        }[];
      } finally {
        db.close();
      }
    },
  };
}
