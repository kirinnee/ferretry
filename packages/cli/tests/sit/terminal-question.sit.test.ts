/**
 * A QUESTION AT A REAL TERMINAL. `fy login signin` printed the page to open and then said it "cannot run without a terminal",
 * in a terminal: the shell never handed a plugin's verb the question. Here the real entry runs on a real pseudo-terminal, with
 * the bare environment a wrapper script leaves (`env -i`), against a stand-in daemon.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pkg from '../../package.json' with { type: 'json' };
import { HEALTH, standInDaemon } from '../integration/support/stand-in-daemon.ts';
import { defaultCommand } from './driver.ts';

const packageDirectory = join(import.meta.dir, '..', '..');
const command = defaultCommand(Object.values(pkg.bin)[0] ?? 'bin/fy.ts', packageDirectory);
const generated = readFileSync(join(packageDirectory, 'src', 'generated', 'commands.ts'), 'utf8');
const PLUGINS = {
  protocol: 1,
  plugins: [
    { id: 'kernel', on: true, contract: /^\s*kernel: \{ contract: "([0-9a-f]+)"/mu.exec(generated)?.[1] },
    ...[...generated.matchAll(/\{ id: "([^"]+)", contract: "([0-9a-f]+)"/gu)].map(([, id, contract]) => ({
      id,
      on: true,
      contract,
    })),
  ],
};
const NOW = '2026-12-23T12:00:00.000Z';

let home: string;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-pty-'));
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

const environment = (url: string): Record<string, string> => ({
  HOME: home,
  FY_HOME: join(home, 'fy-home'),
  FY_URL: url,
  FY_TOKEN: 'made-up-token',
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  TERM: 'xterm-256color',
});

/** A stand-in that answers each path of `answers`, and what every command reads first. */
const daemon = (answers: Readonly<Record<string, unknown>>) =>
  standInDaemon((request, path) => {
    const known: Readonly<Record<string, unknown>> = {
      '/v1/health': HEALTH,
      '/v1/plugins': PLUGINS,
      '/v1/grants': { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] },
      ...answers,
    };
    const answer = known[`${request.method} ${path}`] ?? known[path];
    return answer === undefined
      ? Response.json({ error: 'no' }, { status: 404 })
      : Response.json(answer, { headers: { etag: '"1"' } });
  });

/** Runs `fy <args>` on a pseudo-terminal and types `answer` (Enter unless `end` says another key) once `asks` is on the screen. */
async function atTerminal(
  url: string,
  args: readonly string[],
  asks: string,
  answer: string,
  { end = '\r', env = {} }: { readonly end?: string; readonly env?: Readonly<Record<string, string>> } = {},
) {
  let screen = '';
  let asked = false;
  const child = Bun.spawn([...command, ...args], {
    env: { ...environment(url), ...env },
    timeout: 25_000,
    killSignal: 'SIGKILL',
    terminal: {
      cols: 200,
      rows: 40,
      data: (terminal, chunk) => {
        screen += new TextDecoder().decode(chunk);
        if (asked || !screen.includes(asks)) return;
        asked = true;
        terminal.write(`${answer}${end}`);
      },
    },
  });
  const code = await child.exited;
  return { screen, asked, code };
}

describe('a sign-in at a real terminal (SIT)', () => {
  const link = `https://claude.com/cai/oauth/authorize?code=true&client_id=made-up&scope=a+b&state=${'s'.repeat(300)}END`;
  const flow = {
    harness: 'claude-code',
    flowId: 'flow-1',
    loginId: 'claude-login',
    identity: 'made-up',
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  };
  const waiting = { ...flow, state: 'awaiting-code', verificationUrl: link };
  const signIn = () =>
    daemon({
      '/v1/logins/sign-in': waiting,
      '/v1/logins/sign-in/flow-1': waiting,
      'POST /v1/logins/sign-in/flow-1': { outcome: 'accepted', flow: { ...flow, state: 'complete' } },
    });

  it('asks for the code after the whole link, never shows it, and hands it in', async () => {
    const { seen, url } = signIn();
    const code = 'made-up-code#made-up-state';

    const ran = await atTerminal(url, ['login', 'signin', 'claude-login'], 'Paste the code the page shows', code);

    expect(ran.screen).toContain(link);
    expect(ran.screen).not.toContain('made-up-code');
    expect(ran.screen).not.toContain('without a terminal');
    expect(ran.screen).toContain('Signed in. claude-login is ready to use.');
    expect(ran.code).toBe(0);
    const sent = seen.find(request => request.method === 'POST' && request.path.endsWith('/flow-1'));
    expect(JSON.parse(sent?.body ?? '{}')).toEqual({ code });
  });

  it('stops the sign-in on the machine too when a person presses Ctrl-C at the code', async () => {
    const { seen, url } = signIn();
    const ran = await atTerminal(url, ['login', 'signin', 'claude-login'], 'Paste the code the page shows', '', {
      end: '\u0003',
    });
    expect(ran.asked, ran.screen).toBe(true);
    expect(ran.code).toBe(130);
    expect(seen.some(request => request.method === 'DELETE' && request.path.endsWith('/flow-1'))).toBe(true);
    expect(seen.some(request => request.method === 'POST' && request.path.endsWith('/flow-1'))).toBe(false);
  });

  it('asks nothing when its output is a pipe: it refuses, and stops the sign-in it began', async () => {
    const { seen, url } = signIn();
    const child = Bun.spawn([...command, 'login', 'signin', 'claude-login'], {
      env: environment(url),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 25_000,
      killSignal: 'SIGKILL',
    });
    const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(err).toContain('cannot run without a terminal');
    expect(code).toBe(1);
    expect(seen.some(request => request.method === 'DELETE' && request.path.endsWith('/flow-1'))).toBe(true);
  });
});

/** One command of a plugin that asks: what it asks, what is typed (never a yes), and what it says then. */
interface Asking {
  readonly plugin: string;
  readonly args: readonly string[];
  readonly answers?: Readonly<Record<string, unknown>>;
  readonly asks: string;
  readonly types: string;
  readonly says: string;
}

const id22 = 'A'.repeat(22);
const item = { '/v1/config/file': { path: 'made-up/spare.yaml', exists: true, text: 'a: 1\n', etag: 'e1' } };
const everything = Object.fromEntries(
  ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets', 'sharing', 'voice', 'device'].map(
    name => [name, { use: true, configure: true }],
  ),
);
const firstStep = { plugin: 'logins', id: 'login', title: 'Sign in', order: 1 };

const ASKING: readonly Asking[] = [
  {
    plugin: 'core/ferrets',
    args: ['stop', 'label', 'spare'],
    answers: {
      '/v1/ferrets': [
        {
          id: 'made-up-1',
          name: 'wren',
          role: 'lead',
          harness: 'claude-code',
          runner: 'tmux',
          state: 'idle',
          createdAt: NOW,
          stateAt: NOW,
          label: 'spare',
        },
      ],
    },
    asks: 'Type "stop 1" to confirm:',
    types: 'no',
    says: 'no sessions were stopped',
  },
  {
    plugin: 'core/ferrets',
    args: ['worktree', 'rm', '/made-up/spare'],
    answers: {
      '/v1/worktrees/removal': { removable: true, path: '/made-up/spare', branch: 'feat/spare', blockers: [] },
    },
    asks: 'Type "remove" to confirm:',
    types: 'no',
    says: 'removal cancelled',
  },
  {
    plugin: 'core/vault',
    args: ['secret', 'set', 'MADE_UP'],
    asks: 'value for MADE_UP',
    types: '',
    says: 'no value typed',
  },
  {
    plugin: 'plugins/access',
    args: ['device', 'revoke', 'Laptop'],
    answers: {
      '/v1/pair/devices': {
        devices: [
          {
            id: `fy_device_id_${id22}`,
            name: 'Laptop',
            platform: 'browser',
            createdAt: NOW,
            lastSeenAt: NOW,
            idleExpiresAt: NOW,
            grants: everything,
          },
        ],
        hostLocal: true,
        mayWiden: everything,
      },
    },
    asks: 'Type "revoke" to confirm:',
    types: 'no',
    says: 'Revoke cancelled',
  },
  {
    plugin: 'plugins/accounts',
    args: ['account', 'password', 'discard', 'MADE_UP'],
    asks: 'Forget the pending password of MADE_UP?',
    types: 'no',
    says: 'Kept the pending password of MADE_UP.',
  },
  {
    plugin: 'plugins/agenda',
    args: ['agenda', 'clear', '--agents'],
    answers: { '/v1/agenda/clear-agents': { cleared: 2, ferrets: 1 } },
    asks: 'Dismiss 2 open asks on 1 agent ferret? [y/N]',
    types: 'n',
    says: 'Nothing was cleared.',
  },
  ...(
    [
      ['plugins/claude-code', ['harness', 'claude-code', 'settings', 'rm', 'spare'], 'Claude Code settings item'],
      ['plugins/codex', ['harness', 'codex', 'settings', 'rm', 'spare'], 'Codex settings item'],
      ['plugins/mcp', ['mcp', 'rm', 'spare'], 'MCP server'],
    ] as const
  ).map(([plugin, args, noun]) => ({
    plugin,
    args,
    answers: item,
    asks: `Remove ${noun} spare? A profile that still lists it will report it missing. [y/N]`,
    types: 'n',
    says: 'Nothing was changed',
  })),
  {
    plugin: 'plugins/git-accounts',
    args: ['git', 'account', 'add', '--token'],
    asks: 'GitHub token (hidden',
    types: '',
    says: 'no token typed',
  },
  {
    plugin: 'plugins/onboarding',
    args: ['onboard'],
    answers: {
      '/v1/onboarding': { steps: [{ ...firstStep, state: 'pending' }], complete: false, setUp: false },
      '/v1/logins': { logins: [] },
      '/v1/onboarding/steps/logins/login': { ...firstStep, state: 'skipped' },
    },
    asks: '[L]ater, [s]kip, or [d]one',
    types: 's',
    says: 'Sign in',
  },
  {
    plugin: 'plugins/registry',
    args: ['registry', 'rm', 'Spare'],
    answers: {
      '/v1/registries': {
        publisher: `fy_daemon_${'A'.repeat(43)}`,
        registries: [
          {
            id: `cat_${id22}`,
            name: 'Spare',
            description: '',
            publisherName: 'dev-box',
            visibility: 'members',
            revision: 1,
            issuedAt: NOW,
            createdAt: NOW,
            role: 'collection',
            items: [],
          },
        ],
      },
    },
    asks: 'Delete registry Spare',
    types: 'n',
    says: 'cancelled',
  },
  {
    plugin: 'plugins/runtimes',
    args: ['runtime', 'rm', 'spare'],
    answers: {
      '/v1/runtimes/machine': {
        name: 'dev-box',
        format: 'present',
        setUp: true,
        defaultRuntime: null,
        agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false },
        browserPorts: 'random',
        browserFirewallFailure: 'warn',
        autoResume: true,
        lastAutoResume: null,
        tools: [],
        runtimeCount: 1,
        runningSessions: 0,
        authority: { mayApply: true, applyRefusal: 'granted' },
      },
      '/v1/runtimes/proposals': {
        id: `fy_fprop_${id22}`,
        revision: 'r1',
        change: { kind: 'runtime.remove', name: 'spare' },
        summary: 'Remove runtime spare',
        consequences: [],
        expiresAt: NOW,
        state: 'pending',
        preview: { kind: 'apply', operations: [], documents: [], runtimes: [] },
      },
    },
    asks: 'Go ahead? [y/N]',
    types: 'n',
    says: 'Nothing was changed.',
  },
];

describe('every plugin whose commands ask, asks at a real terminal (SIT)', () => {
  for (const { plugin, args, answers = {}, asks, types, says } of ASKING)
    it(`${plugin}: fy ${args.join(' ')}`, async () => {
      const { url } = daemon(answers);
      const ran = await atTerminal(url, args, asks, types);
      expect(ran.asked, ran.screen).toBe(true);
      expect(ran.screen.slice(ran.screen.indexOf(asks) + asks.length)).toContain(says);
    });

  // A terminal is not yet a person: a program that wants JSON and a ferret in its own pane would wait for ever.
  for (const [where, more, env] of [
    ['with --json', ['--json'], {}],
    ["in a ferret's own pane", [], { FY_SESSION_ID: 'made-up-ferret' }],
  ] as const)
    it(`asks nothing ${where}, though there is a terminal`, async () => {
      const row = ASKING.find(({ plugin }) => plugin === 'plugins/runtimes');
      if (row === undefined) throw new Error('no row to ask with');
      const { seen, url } = daemon(row.answers ?? {});
      const ran = await atTerminal(url, [...row.args, ...more], row.asks, 'y', { env });
      expect(ran.asked, ran.screen).toBe(false);
      expect(ran.code).not.toBe(0);
      expect(seen.some(request => request.path.endsWith('/apply'))).toBe(false);
    });

  it('leaves out no plugin that asks: a new one needs a row here', async () => {
    const packages = join(packageDirectory, '..');
    const asking = new Set<string>();
    for await (const file of new Bun.Glob('{core,plugins}/*/cli/**/*.ts').scan({ cwd: packages })) {
      const text = await readFile(join(packages, file), 'utf8');
      if (/prompt\.ask\(|[pP]romptHidden\??\.?\(|askHidden\(|configItemVerbs\(/u.test(text))
        asking.add(file.split('/').slice(0, 2).join('/'));
    }
    expect([...asking].sort()).toEqual([...new Set(['plugins/logins', ...ASKING.map(row => row.plugin)])].sort());
  });
});
