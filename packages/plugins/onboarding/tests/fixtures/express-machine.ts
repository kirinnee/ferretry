import { REAL_PROVIDER_PRESET_CATALOG, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';

const AT = '2026-12-22T19:00:00.000Z';
/** Invented: no company made it. */
export const KEY = 'sk-made-up-key-000000';

/** A made-up machine: a vault, logins and one provider that answers `code`. Every call is kept, bodies too. */
export function expressMachine(
  code: 'ok' | 'rejected' | 'unreachable' | 'not_testable',
  vault: string[] = [],
  fail?: string,
) {
  const calls: { route: string; body: unknown }[] = [];
  const logins = new Set<string>();
  const secrets = new Set(vault);
  let staged: { kind: string; id: string; harness?: string } | undefined;
  const client = {
    call: async (route: string, init: { params?: Record<string, string>; body?: unknown } = {}): Promise<unknown> => {
      calls.push({ route, body: init.body });
      if (route === fail) throw new Error(`refused while holding ${KEY}`);
      switch (route) {
        case 'GET /v1/ferrets':
          return [];
        case 'GET /v1/logins/presets':
          return REAL_PROVIDER_PRESET_CATALOG;
        case 'GET /v1/secrets':
          return { secrets: [...secrets].map(name => ({ name })) };
        case 'POST /v1/secrets':
          secrets.add((init.body as { name: string }).name);
          return {};
        case 'DELETE /v1/secrets/:name':
          secrets.delete(init.params?.name ?? '');
          return undefined;
        case 'GET /v1/logins':
          return { format: 1, machine: 'm', logins: [...logins].map(id => sampleLogin(id, { store: 'environment' })) };
        case 'POST /v1/logins/changes':
          staged = init.body as { kind: string; id: string };
          return { id: 'c1', change: staged, summary: 's', consequences: [], expiresAt: AT, state: 'pending' };
        case 'POST /v1/logins/changes/:changeId/apply':
          if (staged?.kind === 'login.add') logins.add(staged.id);
          else logins.delete(staged?.id ?? '');
          return { outcome: 'applied' };
        case 'POST /v1/logins/:loginId/test':
          return {
            loginId: init.params?.loginId,
            ok: code === 'ok',
            code,
            message: 'It could not be reached.',
            spent: 'nothing',
            at: AT,
          };
        default:
          throw new Error(`no answer for ${route}`);
      }
    },
  };
  return { client: client as unknown as PluginClient, calls, logins, secrets };
}

/** What the machine's scan says of a person whose own Claude Code runs on a provider. */
export const foundScan = (runsOn: object, tools: readonly object[] = []) => ({
  machine: 'studio',
  format: 'present',
  tools,
  harnesses: [
    {
      harness: 'claude-code',
      installed: true,
      account: { state: 'not-signed-in' },
      runsOn,
      mcpServers: [],
      skills: [],
      secretKeys: [],
      missingCommands: [],
      problems: [],
    },
  ],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
});

type Hello = 'ok' | 'question' | 'recovered' | 'reported' | 'error' | 'stopped';
const TOOL = { harness: 'claude-code', label: 'Claude Code' };
const runtime = (name: string, available = true) => ({
  name,
  wrapper: `/bin/${name}`,
  harness: 'claude-code',
  credential: { id: name },
  launch: { available },
});

/** The same made-up machine once a login is there: a tool to install, one runtime, projects and a first ferret that answers. */
export function helloMachine({
  hello = 'ok',
  defaultRuntime = null,
  others = [],
  folderTaken = false,
  busy = false,
}: {
  readonly hello?: Hello;
  readonly defaultRuntime?: string | null;
  readonly others?: readonly { readonly name: string; readonly available: boolean }[];
  readonly folderTaken?: boolean;
  /** Somebody already works on the login Express made. */
  readonly busy?: boolean;
} = {}) {
  const starts: { body: unknown; requestId: string | undefined }[] = [];
  const defaults: unknown[] = [];
  const stops: string[] = [];
  const running = new Set<string>(busy ? ['theirs-too'] : []);
  const machine = expressMachine('ok');
  let installed = false;
  const words = {
    ok: [
      { kind: 'user', text: 'hello' },
      { kind: 'assistant-text', text: 'I will look first.' },
      { kind: 'assistant-text', text: 'Hello! What should we build?' },
    ],
    reported: [{ kind: 'assistant-text', text: 'API Error: 402 Insufficient Balance' }],
    error: [{ kind: 'error', text: 'the request was refused' }],
    recovered: [
      { kind: 'error', text: 'busy, trying again' },
      { kind: 'assistant-text', text: 'Hello!' },
    ],
    question: [{ kind: 'user', text: 'hello' }],
    // It said something on its way and then was gone: not an answer.
    stopped: [{ kind: 'assistant-text', text: 'I will look first.' }],
  }[hello];
  const client = {
    subscribe: () => () => undefined,
    call: async (
      route: string,
      init: {
        params?: Record<string, string>;
        query?: Record<string, string>;
        body?: unknown;
        headers?: Record<string, string>;
      } = {},
    ): Promise<unknown> => {
      switch (route) {
        case 'GET /v1/runtimes/setup/scan':
          return {
            machine: 'studio',
            format: 'present',
            tools: [
              installed
                ? { ...TOOL, installed }
                : { ...TOOL, installed, install: { kind: 'runnable', command: 'the official release', pinned: true } },
            ],
            harnesses: [],
            runtimes: [],
            updates: [],
            duplicates: [],
            notes: [],
            importing: { available: true },
          };
        case 'POST /v1/runtimes/machine/tools/install':
          installed = true;
          return { outcomes: [{ harness: 'claude-code', outcome: 'installed', command: 'x', output: [] }] };
        case 'GET /v1/runtimes':
          // The login a sign-in plan makes is `claude`: its runtime is here as well, so the first look of sayHello finds one and never waits
          // for it. That wait is a real 500 ms timer, which the unit-real-guard fails when a loaded machine lets it run out inside the test.
          return {
            runtimes: [
              runtime('deepseek'),
              ...(others.some(other => other.name === 'claude') ? [] : [runtime('claude')]),
              ...others.map(other => runtime(other.name, other.available)),
            ],
          };
        case 'GET /v1/runtimes/machine':
          return {
            name: 'studio',
            format: 'present',
            setUp: true,
            defaultRuntime,
            agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false },
            browserPorts: 'random',
            browserFirewallFailure: 'warn',
            autoResume: true,
            lastAutoResume: null,
            tools: [],
            runtimeCount: 1,
            runningSessions: 0,
            authority: { mayApply: true, applyRefusal: 'granted' },
          };
        case 'POST /v1/runtimes/proposals':
          defaults.push((init.body as { change: { defaultRuntime: string } }).change.defaultRuntime);
          return { id: 'p1' };
        case 'POST /v1/runtimes/proposals/:proposalId/apply':
          return { outcome: 'applied' };
        case 'GET /v1/projects/folders':
          return { path: '/home/sam' };
        case 'POST /v1/projects': {
          const { kind, path } = init.body as { kind: string; path: string };
          if (folderTaken && kind === 'new-folder') throw new Error('That folder is already there.');
          return { path };
        }
        case 'POST /v1/ferrets':
          starts.push({ body: init.body, requestId: init.headers?.['x-fy-request-id'] });
          running.add(`f${starts.length}`);
          return { id: `f${starts.length}` };
        case 'GET /v1/ferrets/by-request/:requestId': {
          const at = starts.findIndex(start => start.requestId === init.params?.requestId);
          if (at < 0 || (init.query?.payload ?? '').length !== 64)
            throw Object.assign(new Error('none'), { status: 404 });
          return { id: `f${at + 1}`, name: 'juniper' };
        }
        case 'GET /v1/ferrets':
          // Another ferret, on another login: nobody may stop it.
          return [
            { id: 'theirs', login: 'mine', state: 'idle' },
            ...[...running].map(id => ({ id, login: 'deepseek', state: 'idle' })),
          ];
        case 'GET /v1/ferrets/:ferretId':
          return { name: 'juniper', state: hello === 'stopped' ? 'stopped' : 'idle' };
        case 'POST /v1/ferrets/:ferretId/stop':
          stops.push(init.params?.ferretId ?? '');
          running.delete(init.params?.ferretId ?? '');
          return {};
        case 'GET /v1/ferrets/:ferretId/question':
          return { question: hello === 'question' ? { text: 'What should we build?' } : null };
        case 'GET /v1/ferrets/:ferretId/conversation-rows':
          return { rows: words };
        default:
          return machine.client.call(route as never, init as never);
      }
    },
  };
  return {
    client: client as unknown as PluginClient,
    starts,
    defaults,
    stops,
    logins: machine.logins,
    secrets: machine.secrets,
  };
}
