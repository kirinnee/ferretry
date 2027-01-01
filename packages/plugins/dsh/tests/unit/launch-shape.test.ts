import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpArgv, assertDshArgv, DSH_TAILS, versionArgv } from '../../daemon/lib/argv.ts';
import {
  DSH_HOME_ENV,
  DSH_TELEMETRY_ENV,
  isolatedCommand,
  isolatedEnvironment,
  SETTABLE_NAMES,
  SHELL_CREDENTIAL,
  UNSET,
} from '../../daemon/lib/environment.ts';
import { DSH_API_KEY_VARIABLE } from '../../contract/index.ts';
import { mcpServers } from '../../daemon/lib/mcp.ts';
import { patchLayer } from '../../daemon/lib/home.ts';
import { SHELL_PLUGIN_TEXT } from '../../daemon/shell-plugin.ts';

const HOME = '/state/dsh/agent-homes/f1';
const NODE = '/opt/node-24.23.0/node';
const ENTRY = '/opt/dsh/lib/bin.js';

describe('the argv allowlist: dsh is only ever an ACP agent over stdio', () => {
  test('the table holds exactly the two closed tails', () => {
    expect(DSH_TAILS).toEqual({ acp: ['--profile', 'acp'], version: ['--version'] });
    expect(acpArgv(NODE, ENTRY)).toEqual([NODE, ENTRY, '--profile', 'acp']);
    expect(versionArgv(ENTRY)).toEqual([ENTRY, '--version']);
  });

  test.each([
    'web',
    'headless',
    'sdk',
    'tui',
    'plugin',
    '--host',
    '--host=0.0.0.0',
    '--port',
    '--port=3080',
    '--public-url=https://x',
    '--trusted-host=x',
    '--tls-cert',
    '--tls-key',
    '--inspect=0.0.0.0:9229',
    '--no-open',
  ])('%s is refused wherever it appears', word => {
    expect(() => assertDshArgv([NODE, ENTRY, word])).toThrow('as an ACP agent only');
    expect(() => assertDshArgv([word, ENTRY])).toThrow('as an ACP agent only');
    expect(() => acpArgv(NODE, word)).toThrow('as an ACP agent only');
    expect(() => versionArgv(word)).toThrow('as an ACP agent only');
  });

  test('the whole launch command is the one closed shape: env, unsets, registered assignments, two programs, the ACP tail', () => {
    const command = isolatedCommand(HOME, acpArgv(NODE, ENTRY));
    expect(command[0]).toBe('env');
    const rest = command.slice(1);
    let at = 0;
    while (rest[at] === '-u') at += 2;
    const assignments: string[] = [];
    while (/^[A-Z_]+=/u.test(rest[at] ?? '')) assignments.push((rest[at++] as string).split('=')[0] as string);
    // Every variable it sets is one the harness registers with the runner, and nothing else follows but the program and its tail.
    expect(assignments).toEqual(SETTABLE_NAMES.filter(name => assignments.includes(name)));
    expect(assignments.sort()).toEqual([...SETTABLE_NAMES].sort());
    expect(rest.slice(at)).toEqual([NODE, ENTRY, '--profile', 'acp']);
    for (const word of command) expect(word).not.toMatch(/^(?:web|headless|sdk|--host|--port|--public-url|--tls-)/u);
  });
});

describe('the environment', () => {
  test('every variable the command sets is a plain name, and none is one that loads code', () => {
    for (const name of SETTABLE_NAMES) expect(name).not.toMatch(/^(?:PATH|NODE_|NPM_|BUN_|LD_|DYLD_)/u);
    expect(SETTABLE_NAMES).toEqual([...Object.keys(DSH_HOME_ENV), ...Object.keys(DSH_TELEMETRY_ENV)]);
  });

  test('telemetry is off: the mode is DISABLED and the address is one nothing listens on', () => {
    expect(DSH_TELEMETRY_ENV).toEqual({
      DSH_TELEMETRY_MODE: 'DISABLED',
      DSH_TELEMETRY_OTLP_URL: 'http://127.0.0.1:9/v1/logs',
    });
    const command = isolatedCommand(HOME, acpArgv(NODE, ENTRY));
    expect(command).toContain('DSH_TELEMETRY_MODE=DISABLED');
    expect(command.join(' ')).not.toContain('deepseeksvc');
  });

  test('the composed config agrees with the environment: the patch layer disables the same exporter', () => {
    const layers = Bun.YAML.parse(patchLayer('deepseek-v4-flash', '/h/tmp')) as {
      id: string;
      config: Record<string, unknown>;
    }[];
    const telemetry = layers.find(layer => layer.id === 'session-telemetry-otel');
    expect(telemetry?.config).toEqual({
      mode: DSH_TELEMETRY_ENV.DSH_TELEMETRY_MODE,
      exporter: { url: DSH_TELEMETRY_ENV.DSH_TELEMETRY_OTLP_URL },
    });
    expect(JSON.stringify(layers)).not.toContain('deepseeksvc');
  });

  test('Node’s code-loading variables are unset, and the login’s own key is not', () => {
    const unset: readonly string[] = UNSET;
    for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_DEBUG', 'NODE_V8_COVERAGE', 'NODE_REPL_EXTERNAL_MODULE'])
      expect(unset).toContain(name);
    expect(unset).not.toContain(DSH_API_KEY_VARIABLE);
    expect(DSH_API_KEY_VARIABLE).toBe('DEEPSEEK_API_KEY');
  });

  test('every path is inside the one home, and a home that could escape is refused', () => {
    const env = isolatedEnvironment(HOME);
    expect(env.DSH_HOME).toBe(HOME);
    for (const value of Object.values(env)) expect(value.startsWith(HOME)).toBe(true);
    for (const bad of ['relative/home', '/a/../b', '/a/./b', '/a//b', '/', '/a/b/', '/a;b'])
      expect(() => isolatedEnvironment(bad)).toThrow('canonical absolute private home');
  });
});

describe('the plugin that lets the shell speak', () => {
  interface Registered {
    readonly variables: Record<string, unknown>;
    readonly resolve: () => Record<string, string>;
  }
  /** Runs the very text a launch writes, as dsh does: it is loaded from a file beside the patch layer. */
  const taken = async (token: string | undefined): Promise<{ registered: Registered[]; note: string | undefined }> => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-dsh-plugin-'));
    const before = process.env.FY_SESSION_TOKEN;
    try {
      const file = join(folder, 'ferretry-shell.mjs');
      await writeFile(file, SHELL_PLUGIN_TEXT);
      if (token === undefined) delete process.env.FY_SESSION_TOKEN;
      else process.env.FY_SESSION_TOKEN = token;
      const plugin = (await import(file)) as { inject: string[]; apply: (ctx: unknown) => void };
      expect(plugin.inject).toEqual(['shellEnv']);
      const registered: Registered[] = [];
      plugin.apply({ shellEnv: { register: (one: Registered) => void registered.push(one) } });
      return { registered, note: await readFile(join(folder, 'ferretry-shell-ready'), 'utf8').catch(() => undefined) };
    } finally {
      if (before === undefined) delete process.env.FY_SESSION_TOKEN;
      else process.env.FY_SESSION_TOKEN = before;
      await rm(folder, { recursive: true, force: true });
    }
  };

  test('hands the shell this ferret’s own credential under dsh’s name, and says that it did', async () => {
    const { registered, note } = await taken('fys_made-up');
    expect(registered).toHaveLength(1);
    expect(Object.keys(registered[0]?.variables ?? {})).toEqual([SHELL_CREDENTIAL]);
    expect(registered[0]?.resolve()).toEqual({ [SHELL_CREDENTIAL]: 'fys_made-up' });
    expect(note).toBe('ready\n');
  });

  test.each([undefined, '', 'the-owners-token', ' fys_made-up'])(
    'hands over nothing that is no ferret’s credential: %p',
    async token => {
      expect(await taken(token)).toEqual({ registered: [], note: undefined });
    },
  );

  test('holds names and no value, is named beside the patch layer, and its variable is never inherited', () => {
    expect(SHELL_PLUGIN_TEXT.match(/fys_/gu)).toHaveLength(1);
    expect(SHELL_PLUGIN_TEXT).toContain("startsWith('fys_')");
    expect(Bun.YAML.parse(patchLayer('deepseek-v4-flash', '/h/tmp'))).toContainEqual({
      insert: [{ id: 'ferretry-shell', name: './ferretry-shell.mjs' }],
    });
    expect(UNSET as readonly string[]).toContain(SHELL_CREDENTIAL);
    expect(SETTABLE_NAMES).not.toContain(SHELL_CREDENTIAL);
  });
});

describe('MCP servers', () => {
  const part = (name: string, config: unknown) => ({ kind: 'mcp' as const, name, config: config as never });

  test('a command and an HTTP server become session servers; other parts are ignored', () => {
    expect(
      mcpServers([
        part('a', { command: '/bin/a' }),
        part('b', { url: 'https://x/mcp' }),
        { kind: 'instruction', id: 'i', text: 'x' },
      ]),
    ).toEqual([
      { name: 'a', command: '/bin/a', args: [], env: {} },
      { name: 'b', type: 'http', url: 'https://x/mcp', headers: {} },
    ]);
  });

  test.each([
    ['not an object', 'text', 'unsupported MCP server'],
    ['an array', [], 'unsupported MCP server'],
    ['a server over SSE', { url: 'https://x', type: 'sse' }, 'not SSE'],
    ['no command', { args: [] }, 'unsupported MCP command'],
    ['args that are not a list', { command: '/a', args: 'x' }, 'unsupported MCP command'],
    ['an arg that is not text', { command: '/a', args: [1] }, 'unsupported MCP command'],
    ['env that is not a record', { command: '/a', env: 'x' }, 'env is not a list'],
    ['an env value that is not text', { command: '/a', env: { K: 1 } }, 'env has a value that is not text'],
    ['an env value naming a secret', { command: '/a', env: { K: 'x${secret:NAME}' } }, 'stored secret'],
    ['a header naming a secret', { url: 'https://x', headers: { A: '${secret:NAME}' } }, 'stored secret'],
    ['headers that are not a record', { url: 'https://x', headers: [] }, 'headers is not a list'],
  ])('%s is a named refusal', (_name, config, sentence) => {
    expect(() => mcpServers([part('s', config)])).toThrow(sentence);
  });
});
