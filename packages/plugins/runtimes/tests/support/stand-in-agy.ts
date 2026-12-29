import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'bun:test';
import { type FreshDaemon, type FreshDaemonOptions, startFreshDaemon } from './fresh-daemon.ts';

/**
 * THE ANTIGRAVITY WAY WITH A STAND-IN `agy`, for the SITs of an agent that outlives a restart. A real `fyd` on an empty home whose
 * Antigravity harness is told (`harness-antigravity.yaml`) to use a script named `agy` that answers `--version` and runs the fake ACP
 * agent for `acp`, and whose host holds a made-up sign-in file: the one harness that says its agent may outlive the daemon
 * (`AcpLaunch.runsOn`) therefore takes the very way a real Antigravity ferret takes, with no real agent and no network.
 *
 * What the agent does is a script (`script.json` in the ferret's folder, read when the agent starts): `say` and `ask` below build its steps.
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FAKE_AGENT = path.join(ROOT, 'packages/plugins/acp/tests/fixtures/fake-acp-agent.ts');
const CLIENT = `#!/bin/sh\nexec ${
  (process.env.CLI_BIN ?? '') !== ''
    ? `"${process.env.CLI_BIN}"`
    : `"${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}"`
} "$@"\n`;

export interface AgyRig {
  readonly daemon: FreshDaemon;
  /** The runtime's wrapper, as `POST /v1/ferrets` names it. */
  readonly runtime: string;
  /** Where the fake agent logs what it was told (`permissionAnswer`, prompts), and the script the NEXT agent will read. */
  readonly logPath: string;
  /** Sets what the next agent that starts will do (one list of steps per prompt). */
  readonly script: (prompts: readonly Record<string, unknown>[][]) => Promise<void>;
  /** The launch mode of the NEXT ferrets: `auto` means the agent ASKS (a tightening, in force at once); `skip` (the default) allows once by itself. */
  readonly permissionMode: (mode: 'auto' | 'skip') => Promise<void>;
  readonly stop: () => Promise<void>;
}

/** What the looks below need of a rig: its daemon. */
type OnDaemon = Pick<AgyRig, 'daemon'>;

export const say = (text: string): Record<string, unknown> => ({
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
});

/** A question to the person: a tool call that wants a yes (what a real agent sends as `session/request_permission`). */
export const ask = (tool: string): Record<string, unknown> => ({
  toolCall: { toolCallId: tool, title: `Run ${tool}`, kind: 'execute', rawInput: { command: tool } },
  options: [
    { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
  ],
});

/** The agent says the tool is done. */
export const done = (tool: string): Record<string, unknown> => ({
  update: { sessionUpdate: 'tool_call_update', toolCallId: tool, status: 'completed' },
});

/** `options`: when the housekeeping jobs may begin (`startFreshDaemon`); without it never within a test. */
export async function startAgyRig(options: Pick<FreshDaemonOptions, 'backgroundDelaySeconds'> = {}): Promise<AgyRig> {
  let logPath = '';
  let projectFolder = '';
  let agyPath = '';
  const daemon = await startFreshDaemon({
    ...options,
    withoutClaude: true,
    clientBesideDaemon: CLIENT,
    seed: async where => {
      projectFolder = where.project;
      const agy = path.join(where.bin, 'agy');
      await writeFile(
        agy,
        `#!/bin/sh\ncase "$1" in\n  --version) echo "agy 1.5.32" ;;\n  acp) exec "${process.execPath}" "${FAKE_AGENT}" ;;\n  *) echo "stand-in agy: $1" >&2; exit 64 ;;\nesac\n`,
      );
      await chmod(agy, 0o755);
      const folder = path.join(where.userHome, '.gemini/antigravity-cli');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(path.join(folder, 'antigravity-oauth-token-unified'), 'a made-up sign-in, not a real one\n', {
        mode: 0o600,
      });
      agyPath = agy;
      logPath = path.join(where.project, 'script.log');
    },
  });
  const post = async (route: string, body: unknown, status = 200) => {
    const answered = await daemon.call('POST', route, body);
    expect(answered.status, `${route} ${answered.text}\n${daemon.logs().slice(-2000)}`).toBe(status);
    return answered.json;
  };
  // A home must be empty at its first start, so the settings go in after it: the limits file is a loosening the daemon holds for its
  // owner (the test is that owner, once), and the harness file names the stand-in program.
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  await writeFile(path.join(daemon.home, 'config/harness-antigravity.yaml'), `binary: ${agyPath}\n`);
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(
      item => item.path.startsWith('limits') || item.path.startsWith('harness-antigravity'),
    );
    for (const item of held) await post('/v1/config/confirm', { path: item.path, etag: item.etag });
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  const proposal = await post('/v1/runtimes/proposals', {
    change: {
      kind: 'runtime.put',
      name: 'agy',
      credential: 'antigravity',
      profile: 'plain',
      createPlainProfile: true,
      harness: 'antigravity',
      create: true,
      namedByOwner: true,
    },
  });
  await post(`/v1/runtimes/proposals/${proposal.id as string}/apply`, {});
  const listed = (await daemon.call('GET', '/v1/runtimes')).json.runtimes as { harness: string; wrapper: string }[];
  const found = listed.find(item => item.harness === 'antigravity');
  expect(found, `${JSON.stringify(listed)}\n${daemon.logs().slice(-2000)}`).toBeDefined();
  return {
    daemon,
    runtime: (found as { wrapper: string }).wrapper,
    logPath,
    script: async prompts => {
      await writeFile(
        path.join(projectFolder, 'script.json'),
        JSON.stringify({ log: logPath, received: path.join(projectFolder, 'script.received'), prompts }),
      );
    },
    permissionMode: async mode => {
      await writeFile(
        path.join(daemon.home, 'config/harness-antigravity.yaml'),
        `binary: ${agyPath}\npermissionMode: ${mode}\n`,
      );
      await Bun.sleep(1_500);
    },
    stop: async () => await daemon.stop(),
  };
}

/** Polls `read` until `done` says so, and says where it stood (and the daemon's own log) when it never did. */
export async function waitFor<T>(
  rig: OnDaemon,
  what: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 45_000,
): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(150);
    value = await read();
  }
  expect(done(value), `${what}: ${JSON.stringify(value)}\n${rig.daemon.logs().slice(-3000)}`).toBe(true);
  return value;
}

export const stateOf = async (rig: OnDaemon, id: string): Promise<string> =>
  ((await rig.daemon.call('GET', `/v1/ferrets/${id}`)).json?.state as string | undefined) ?? '';

/** A question as the person's card reads it. */
interface Card {
  readonly id: string;
  readonly tool: string;
  readonly what?: string;
  readonly options: readonly { readonly kind: string }[];
}

/** The permission card the ferret is stopped on, as a person sees it, or none. */
export const cardOf = async (rig: OnDaemon, id: string): Promise<Card | undefined> =>
  ((await rig.daemon.call('GET', `/v1/ferrets/${id}/prompt`)).json?.permissionRequest as Card | null | undefined) ??
  undefined;

/** Where `marker` stands in the files under the home, one entry per place, so a count that is off says where. */
export async function hits(rig: OnDaemon, marker: string): Promise<string[]> {
  const found: string[] = [];
  for await (const file of new Bun.Glob('state/**/*.jsonl').scan({ cwd: rig.daemon.home })) {
    const text = await readFile(path.join(rig.daemon.home, file), 'utf8');
    for (let n = (text.match(new RegExp(marker, 'gu')) ?? []).length; n > 0; n -= 1) found.push(file);
  }
  return found;
}

/** How many times `marker` stands in the ferret's CHAT file (the ACP transcripts). */
export const inChat = async (rig: OnDaemon, marker: string): Promise<number> =>
  (await hits(rig, marker)).filter(file => file.includes('/acp/')).length;

/** How many times the fake agent logged `marker` (what it was asked and what it was answered). */
export const inLog = async (rig: AgyRig, marker: string): Promise<number> =>
  ((await readFile(rig.logPath, 'utf8').catch(() => '')).match(new RegExp(marker, 'gu')) ?? []).length;

/** The held agents the daemon's own tmux server holds (one session each): never more than one for one ferret. */
export async function heldAgents(rig: AgyRig): Promise<number> {
  const socket = path.join(rig.daemon.home, 'state/terminals/tmux.sock');
  const listed = Bun.spawn(['tmux', '-S', socket, 'list-sessions', '-F', '#S'], { stdout: 'pipe', stderr: 'ignore' });
  const text = await new Response(listed.stdout).text();
  await listed.exited;
  return text.split('\n').filter(line => line !== '').length;
}

/** The run files the daemon keeps for agents it holds (`runs/<ferret>.json`). */
export async function runFiles(rig: OnDaemon): Promise<string[]> {
  const found: string[] = [];
  for await (const file of new Bun.Glob('state/**/runs/*.json').scan({ cwd: rig.daemon.home })) found.push(file);
  return found;
}

export async function startFerret(rig: AgyRig, prompt: string): Promise<string> {
  const started = await rig.daemon.call('POST', '/v1/ferrets', {
    folder: rig.daemon.project,
    mode: 'auto',
    prompt,
    runtime: rig.runtime,
  });
  expect(started.status, `${started.text}\n${rig.daemon.logs().slice(-2000)}`).toBe(201);
  return started.json.id as string;
}
