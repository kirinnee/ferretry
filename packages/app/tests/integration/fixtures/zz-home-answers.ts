/** SCRATCH (never committed): the fake machine in the states of the first page. */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
import { answerFor as base } from './mobile-fake-daemon.ts';

const params = new URLSearchParams(globalThis.location?.search ?? '');
const state = params.get('state') ?? 'normal';
const now = Date.now();
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
type Any = Record<string, any>;

const ferret = (id: string, title: string, st: string, minutes: number, folder: string, extra: Any = {}) => ({
  id, name: id, role: 'lead', mode: 'interactive', harness: 'claude-code', runner: 'tmux', runtime: 'claude-personal', folder,
  state: st, createdAt: at(minutes + 300), stateAt: at(minutes), title, model: 'claude-opus-5-5', effort: 'high', ...extra,
});
const SOME = [
  ferret('zoe', 'Fix the login redirect loop on the settings page', 'working', 2, '/work/fixture'),
  ferret('ada', 'Rebuild the ledger export', 'working', 4, '/work/ledger'),
  ferret('noor', 'Weekly dependency update', 'working', 11, '/work/release', { mode: 'auto', birth: 'agent' }),
  ferret('kai', 'Release train for the 5.0 preview', 'idle', 25, '/work/release'),
  ferret('hadi', 'Docs sweep: rewrite the pairing guide', 'idle', 190, '/work/docs'),
  ferret('piper', 'Ledger rewrite', 'stopped', 400, '/work/ledger', { mode: 'auto', finishedAt: at(400) }),
  ferret('quill', 'Ferretry session turn-001: rebuild the ledger export', 'stopped', 5000, '/work/ledger'),
];
const MANY = [...SOME, ...Array.from({ length: 30 }, (_, i) =>
  ferret(`fx${i}`, i === 0 ? 'Rebuild the ledger export with every column the accountants asked for last spring and the one before' : `Invented ferret number ${i + 1}`, i % 3 === 2 ? 'idle' : i % 11 === 10 ? 'stopped' : 'working', i * 3, '/work/crowd', { mode: i % 2 ? 'auto' : 'interactive' }))];
const FERRETS: Any = { normal: SOME, calm: SOME.map(f => (f.id === 'zoe' ? { ...f } : f)), busy: MANY, new: [] };

const loginBase = (body: Any) => body.logins as Any[];
const word = (w: string, label: string) => ({ word: w, label, reason: w === 'ready' ? 'access_current' : 'not_signed_in', explanation: 'Made up.', lastCheckInconclusive: false, lastCheckedAt: at(24) });
const login = (proto: Any, id: string, label: string, over: Any) => ({ ...proto, id, label, email: undefined, ...over });
const left = (five: number, week: number, fiveIn = 100, weekIn = 4000) => ({ fiveHour: { usedPercent: 100 - five, resetsAt: at(-fiveIn) }, weekly: { usedPercent: 100 - week, resetsAt: at(-weekIn) } });
const logins = (body: Any): Any => {
  const [claude, codex, env] = loginBase(body) as [Any, Any, Any];
  const clean = (l: Any) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined));
  const ready = { status: word('ready', 'Ready'), signIn: { available: false, reason: 'already signed in' } };
  const out = { status: word('needs_sign_in', 'Needs sign-in'), usage: { fiveHour: {}, weekly: {} }, signIn: { available: true } };
  const money = (id: string, label: string, amount: number) => login(env, id, label, { ...ready, usage: { fiveHour: {}, weekly: {}, provider: { ...(claude.usage.provider ?? {}), balance: { amount, currency: 'USD' } } } });
  const none = (id: string, label: string) => login(env, id, label, { ...ready, usage: { fiveHour: {}, weekly: {} } });
  const rows: Any = {
    normal: [login(claude, 'c1', 'home', { ...ready, usage: left(18, 54) }), login(claude, 'c2', 'work', out), login(codex, 'x1', 'personal', out), login(env, 'g', 'GLM / Z.ai', { ...ready, usage: left(85, 91, 190) }), none('o', 'OpenRouter'), none('e', 'ElevenLabs')],
    calm: [login(claude, 'c1', 'home', { ...ready, usage: left(64, 54) }), login(env, 'g', 'GLM / Z.ai', { ...ready, usage: left(85, 91, 190) })],
    busy: [login(claude, 'c0', 'work', out), ...Array.from({ length: 9 }, (_, i) => login(i % 2 ? codex : claude, `l${i}`, `llm${i + 1}`, { ...ready, usage: left([0, 9, 31, 47, 60, 72, 85, 90, 99][i] as number, [38, 22, 54, 71, 80, 85, 91, 95, 99][i] as number, 22 + i * 26) })), none('o', 'OpenRouter'), none('e', 'ElevenLabs')],
    new: [],
  };
  /* PAUSED */ const day = { hard: 20, trigger: 20, spentUsd: 20.4, level: 'over_trigger', startsAt: at(1100), resetsAt: at(-320) };
  rows.busy[3] = { ...rows.busy[3], budget: { timeZone: 'America/Los_Angeles', timeZoneSet: true, daily: day, level: 'over_trigger', unpriced: 0, measured: true } };
  void money;
  return { ...body, logins: rows[state].map(clean) };
};

const asks = (body: Any): Any => {
  if (state === 'calm' || state === 'new') return { ...body, rows: [] };
  const row = body.rows[0];
  if (row === undefined) return body;
  const one = (id: string, from: string, title: string, minutes: number) => ({ ...row, id, ref: `^${id}`, title, from, about: { kind: 'ferret', ref: from }, at: at(minutes) });
  const some = [one('A1', 'zoe', 'Which fix should I apply: patch the guard, or rewrite the reader?', 2)];
  return { ...body, rows: state === 'busy' ? [...some, one('A2', 'ada', 'The old export has 3 columns the new one drops. Keep them?', 4), one('A3', 'ada', 'And the totals row?', 3), ...['kai', 'hadi', 'fx1', 'fx3', 'fx5'].map((f, i) => one(`A${10 + i}`, f, `Invented question of ferret ${f}?`, 20 + i))] : some };
};

const EMPTY: Any = {
  'GET /v1/config/status': { directory: '/c', files: [], issues: [], pending: [] },
  'GET /v1/input-requests': { requests: [] },
  'GET /v1/sign-in-grants': { cards: [] },
  'GET /v1/sign-in-stops': { cards: [] },
  'GET /v1/password-changes': { cards: [], running: [] },
  'GET /v1/ssh-grants': { cards: [] },
  'GET /v1/onboarding': { steps: [], complete: true, setUp: true },
};
export const answerFor = (request: TransportRequest): TransportAnswer | undefined => {
  const key = `${request.method} ${request.path}`;
  if (key === 'GET /v1/asks' && work === 'off') return json({ v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: new Date().toISOString() });
  if (key === 'GET /v1/pair/devices' && new URLSearchParams(location.search).get('clear') === '1') { const got = base(request) as Any; return json({ ...got.body, devices: [] }); }
  if (key === 'GET /v1/phone-approvals') return json({ approvals: [] });
  if (key === 'GET /v1/device-codes') return json({ requests: new URLSearchParams(location.search).get('code') === '1' ? [{ id: 'dc_000000000000000000000001', ferret: 'f1', agentName: 'marlow', terminal: 'dev', service: 'github', code: 'ABCD-1234', host: 'github.com', path: '/login/device', amber: 'program', raisedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 6e5).toISOString(), state: 'waiting' }] : [] });
  if (EMPTY[key] !== undefined && !(key === 'GET /v1/onboarding' && state === 'new')) return json(EMPTY[key]);
  const answer = base(request);
  const body = answer?.body as Any;
  const rows = /^GET \/v1\/ferrets\/([^/]+)\/conversation-rows$/u.exec(key);
  if (rows !== null) {
    const words: Any = { zoe: 'Reading the session guard, then the save handler', ada: 'Rebuilding the totals row, 14 of 20 files', noor: 'Checking which updates break the build' };
    return json({ next: null, below: 'start', head: null, rows: [
      { id: 'u', version: { epoch: 1, seq: 1 }, kind: 'user', text: 'Please go on', at: at(9) },
      ...(words[rows[1] as string] === undefined ? [] : [{ id: 'a', version: { epoch: 1, seq: 2 }, kind: 'assistant-text', text: words[rows[1] as string] + '.', at: at(3) }]),
      { id: 'c', version: { epoch: 1, seq: 3 }, kind: 'tool-call', text: '{"command":"ls"}', tool: { name: 'Bash', id: 'x' } },
    ] });
  }
  if (key === 'GET /v1/config/file' && (request.query as Any)?.path === 'host.yaml') return json({ path: 'host.yaml', exists: true, text: 'name: workshop-host\n', etag: 'e1', ...(typeof body === 'object' && body !== null && answer?.status === 200 ? { ...body, exists: true, text: 'name: workshop-host\n' } : {}) });
  if (key === 'GET /v1/ferrets') return json(FERRETS[state]);
  if (key === 'GET /v1/logins') return json(logins(body));
  if (key === 'GET /v1/agenda/asks') return json(asks(body));
  if (key === 'GET /v1/agenda/open') return json({ sessions: [] });
  if (key === 'GET /v1/warden/status') return json({ ...body, flags: state === 'busy' ? body.flags.map((f: Any) => ({ ...f, name: f.ferret })) : [], notices: [], ferretNotices: new URLSearchParams(location.search).get('told') === '1' ? [{ id: 'A41', ferret: 'zoe', title: 'Zoe is waiting on a trust prompt in Claude Code', why: 'Zoe is waiting on a trust prompt in Claude Code; open its terminal to read and choose.', since: new Date().toISOString() }] : [] });
  if (key === 'GET /v1/git-accounts') return json(new URLSearchParams(location.search).get('told') === '1' ? [{ id: 'github-1', provider: 'github', host: 'github.com', hostUserId: '1', login: 'personal', scopes: [], keys: {}, signedOut: { at: new Date().toISOString(), told: true }, createdAt: new Date().toISOString() }] : []);
  if (key === 'GET /v1/daemon/update' && state !== 'busy') return json({ ...body, available: false, check: { ...body.check, latest: { ...body.check.latest, version: '5.0.0' } } });
  const q = String((request.query as Any)?.q ?? '');
  if (key === 'GET /v1/usage/insights' && q.startsWith('sum by (day)')) {
    const glob = /day="([^"]*)"/u.exec(q)?.[1] ?? '*';
    const raw = (base({ ...request, query: { q: `{day="${glob}"}` } } as TransportRequest)?.body as Any);
    const usd = [4.1, 6.8, 5.2, 3.9, 6.02, 2.86, 3.41];
    const none = { value: 0, known: 1, total: 1, knownSum: 0 };
    const money = (v: number) => ({ value: Math.round(v * 1e6), known: 3, total: 3, knownSum: Math.round(v * 1e6) });
    const all = Object.fromEntries(['tokens','inputTokens','outputTokens','cachedInputTokens','cacheWriteInputTokens','cacheWrite5mInputTokens','cacheWrite1hInputTokens','reasoningTokens','turns','durationMs','activeDurationMs','timeToFirstOutputMs','contextEndPercent'].map(k => [k, none]));
    const rates = { stalled: 0, failed: 0, completed: 1, stall: 0, failure: 0, completion: 1 };
    const results = state === 'new' ? [] : usd.map((v, i) => ({ labels: { day: new Date(now - (6 - i) * 86_400_000 - 8 * 3_600_000).toISOString().slice(0, 10) }, sessions: 3, ...all, rates, equivalentApiCostUsdMicros: money(v) }));
    return json({ ...raw, kind: 'aggregate', aggregation: 'sum', limit: undefined, truncated: undefined, parsed: { ...raw.parsed, aggregation: 'sum', groupBy: ['day'] }, results });
  }
  if (key === 'GET /v1/usage/insights' && state === 'new') return json({ ...body, results: [], scope: { ...body.scope, matched: 0 } });
  if (key === 'GET /v1/usage/budgets' && state === 'busy') {
    const over = structuredClone(body);
    over.budgets[0].login = 'l3'; over.budgets[0].budget.level = 'over_hard';
    over.budgets[0].budget.daily = { ...over.budgets[0].budget.daily, spentUsd: 15.2, level: 'over_hard' };
    return json(over);
  }
  if (key === 'GET /v1/passkeys' && state === 'new') return json({ ...body, passkeys: [], registration: 'open' });
  return answer;
};
