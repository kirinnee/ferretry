/**
 * The fake machine's answers for EXPRESS (`?express=1` on `onboarding-e2e-scene.tsx`): a new computer with git and tmux and NO AI tool. It
 * takes a key into its vault, makes a login from a preset, asks a made-up provider, installs the tool, and starts a first ferret that says
 * hello. Stateful, no network; every key, name and amount is invented. `window.__express` lets a test hold or refuse one answer.
 */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
import type { FakeDaemon } from './onboarding-e2e-daemon.ts';

export interface ExpressSwitches {
  /** What the provider says about a key. */
  key: 'ok' | 'rejected' | 'hold';
  tool: 'ok' | 'fails' | 'hold';
  hello: 'ok' | 'hold' | 'error';
}

const AT = '2026-12-22T19:00:00.000Z';
const LATER = '2026-12-22T19:10:00.000Z';
const LEFT: Readonly<Record<string, object>> = {
  deepseek: { source: 'deepseek-balance', windows: [], balance: { amount: 12.4, currency: 'USD' } },
  'zai-glm': {
    source: 'zai-coding-plan',
    windows: [
      { label: '5h', usedPercent: 4 },
      { label: 'week', usedPercent: 15 },
    ],
  },
  openrouter: { source: 'openrouter-key', windows: [{ label: 'key', unit: 'usd', used: 7.5, limit: 50 }] },
};

interface Login {
  readonly id: string;
  readonly harness: string;
  readonly preset: string | undefined;
}

const held = new Promise<never>(() => undefined);

export function expressRoutes(fake: FakeDaemon) {
  const switches: ExpressSwitches = { key: 'ok', tool: 'ok', hello: 'ok' };
  (globalThis as unknown as { __express: ExpressSwitches }).__express = switches;
  const logins: Login[] = [];
  const staged = new Map<string, Record<string, unknown>>();
  const tools = new Set<string>();
  let defaultRuntime: string | null = null;
  let changes = 0;
  const keyLogin = (login: Login): object => ({
    id: login.id,
    harness: login.harness,
    harnesses: [login.harness],
    store: 'environment',
    label: login.id,
    needsLabel: false,
    sharedWithTerminal: false,
    status: {
      word: 'ready',
      label: 'Ready',
      reason: 'access_current',
      explanation: 'The key works.',
      lastCheckInconclusive: false,
    },
    usage: {
      fiveHour: {},
      weekly: {},
      ...(LEFT[login.preset ?? ''] === undefined
        ? {}
        : { provider: { via: 'endpoint', exhausted: false, unverified: false, at: AT, ...LEFT[login.preset ?? ''] } }),
    },
    usedBy: [],
    signIn: { available: false, reason: 'a key' },
    checkNow: { available: true },
    signOut: { available: false, sentence: 'A key has no sign-out.', runtimesAffected: 1, signsOutTerminal: false },
  });
  const scanTool = (harness: string, label: string): object =>
    tools.has(harness)
      ? { harness, label, installed: true }
      : {
          harness,
          label,
          installed: false,
          install: { kind: 'runnable', command: `the official ${label} release`, pinned: true },
        };

  return (
    request: TransportRequest,
    base: (request: TransportRequest) => TransportAnswer,
  ): TransportAnswer | Promise<TransportAnswer> | undefined => {
    const { method, path } = request;
    const at = `${method} ${path}`;
    const body = request.body as Record<string, unknown> | undefined;
    if (at === 'GET /v1/onboarding') {
      const view = base(request).body as { harnesses: { key: string }[] };
      return json({
        ...view,
        harnesses: view.harnesses.map(harness =>
          tools.has(harness.key) ? harness : { ...harness, install: { found: false, reason: 'not on this computer' } },
        ),
      });
    }
    if (at === 'GET /v1/runtimes/setup/scan') {
      const scan = base(request).body as object;
      return json({
        ...scan,
        tools: [scanTool('claude-code', 'Claude Code'), scanTool('codex', 'Codex')],
        harnesses: [],
        runtimes: [],
      });
    }
    if (at === 'POST /v1/runtimes/machine/tools/install') {
      if (switches.tool === 'hold') return held;
      const [harness = ''] = (body as { harnesses?: string[] }).harnesses ?? [];
      if (switches.tool === 'fails')
        return json({
          outcomes: [
            {
              harness,
              outcome: 'failed',
              cause: 'failed',
              reason: 'This computer is offline.',
              manualCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
              output: [],
            },
          ],
        });
      tools.add(harness);
      return json({ outcomes: [{ harness, outcome: 'installed', command: 'the official release', output: [] }] });
    }
    if (at === 'GET /v1/secrets')
      return json({
        v: 1,
        health: 'ready',
        secrets: [...fake.vault.keys()].map(name => ({ name, createdAt: AT, updatedAt: AT })),
        references: [],
      });
    const secret = /^\/v1\/secrets\/([^/]+)$/u.exec(path);
    if (method === 'DELETE' && secret !== null) {
      fake.vault.delete(secret[1] ?? '');
      return { status: 204, headers: {}, body: undefined };
    }
    if (at === 'POST /v1/logins/changes' && (body?.store === 'environment' || body?.kind === 'login.remove')) {
      changes += 1;
      const id = `express-${changes}`;
      staged.set(id, body);
      return json({ id, change: body, summary: 'A change', consequences: [], expiresAt: LATER, state: 'pending' });
    }
    const applied = /^\/v1\/logins\/changes\/(express-\d+)\/apply$/u.exec(path);
    if (applied !== null) {
      const change = staged.get(applied[1] ?? '') ?? {};
      if (change.kind === 'login.remove') logins.splice(logins.findIndex(login => login.id === change.id) >>> 0, 1);
      else logins.push({ id: String(change.id), harness: String(change.harness), preset: change.preset as string });
      // The real machine says it changed; the pages that show logins listen for that.
      fake.accounts.onChange(String(change.id), 'added');
      return json({ outcome: 'applied' });
    }
    const test = /^\/v1\/logins\/([^/]+)\/test$/u.exec(path);
    if (method === 'POST' && test !== null) {
      if (switches.key === 'hold') return held;
      const ok = switches.key === 'ok';
      return json({
        loginId: test[1],
        ok,
        code: ok ? 'ok' : 'rejected',
        message: ok ? 'The key works.' : 'The provider refused the key.',
        spent: 'nothing',
        latencyMs: 210,
        at: AT,
      });
    }
    if (at === 'GET /v1/logins') {
      const list = base(request).body as { logins: object[] };
      return json({ ...list, logins: [...list.logins, ...logins.map(keyLogin)] });
    }
    if (at === 'GET /v1/runtimes') {
      const list = base(request).body as { runtimes: { harness: string; launch: unknown }[] };
      const launch = (harness: string): object =>
        tools.has(harness) ? { available: true } : { available: false, reason: 'the tool is not installed' };
      return json({
        ...list,
        runtimes: [
          ...list.runtimes.map(runtime => ({ ...runtime, launch: launch(runtime.harness) })),
          ...logins.map(login => ({
            id: `${login.id}-runtime`,
            name: login.id,
            wrapper: login.id,
            harness: login.harness,
            credential: { id: login.id, store: 'environment' },
            profile: 'default',
            stack: { layers: [], resolved: [] },
            modelSet: { models: [] },
            launch: launch(login.harness),
            sameAs: [],
          })),
        ],
      });
    }
    if (at === 'GET /v1/runtimes/machine') return json({ ...(base(request).body as object), defaultRuntime });
    if (at === 'POST /v1/runtimes/proposals')
      defaultRuntime = String((body?.change as { defaultRuntime?: string } | undefined)?.defaultRuntime ?? '');
    if (at === 'GET /v1/projects/folders')
      return json({ path: '/home/sam', parent: null, folders: [], truncated: false });
    if (at === 'POST /v1/projects') return json({ id: 'first', name: 'my-first-ferret-project', path: body?.path });
    if (at === 'POST /v1/ferrets') return json({ id: 'fy_first_ferret' });
    if (at === 'GET /v1/ferrets/fy_first_ferret')
      return json({ id: 'fy_first_ferret', name: 'juniper', state: 'idle' });
    if (at === 'GET /v1/ferrets/fy_first_ferret/question') return json({ question: null });
    if (at === 'POST /v1/ferrets/fy_first_ferret/stop') return json({});
    if (at === 'GET /v1/ferrets/fy_first_ferret/conversation-rows') {
      const row = (kind: string, text: string, seq: number): object => ({
        id: `r${seq}`,
        version: { epoch: 0, seq },
        kind,
        text,
      });
      const rows =
        switches.hello === 'hold'
          ? []
          : switches.hello === 'error'
            ? [row('error', 'the account has no credit left', 1)]
            : [
                row('user', 'hello', 1),
                row('assistant-text', 'Hello! I am awake and your project is open. What should we build first?', 2),
              ];
      return json({ rows, next: null, below: 'start', head: { epoch: 0, seq: 2 } });
    }
    return undefined;
  };
}
