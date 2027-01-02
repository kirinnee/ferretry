// THROWAWAY: a machine that holds three invented items and keeps what is replied. Never to be joined.
type TransportRequest = { path: string; method: string; query?: unknown; body?: unknown };
import { json } from '../../unit/client/fixtures.ts';
const WHO = new URLSearchParams(location.search).get('u3') ?? '';
const LATE = Number(new URLSearchParams(location.search).get('late') ?? 1500);
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const of = (at: number) => (WHO === 'inbox' ? ['zoe', 'kai', 'hadi'][at]! : 'zoe');
const TITLES = ['The plan for the pond pump', 'Which colour for the garden gate?', 'The bench by the old wall'];
const WHERE = ['The plan is written. Nothing is built before you say yes.', 'The gate is bare wood and dry.', 'The bench stands in the shed.'];
interface Item { id: string; from: string; title: string; state: string; waiting: string; reply?: { ferret: string; state: string; at: string }; n: number }
const items: Item[] = [0, 1, 2].map(n => ({ id: `A${n + 1}`, from: of(n), title: TITLES[n]!, state: 'open', waiting: 'owner', n }));
const kept = sessionStorage.getItem('u3');
if (kept !== null) items.splice(0, 3, ...(JSON.parse(kept) as Item[]));
const row = (i: Item) => ({ id: i.id, ref: `^${i.id}`, type: 'agenda', state: i.state, title: i.title, urgency: 1, waiting: i.waiting, about: { kind: 'ferret', ref: i.from }, from: i.from, raisedBy: 'agent', raiser: i.from, at: ago(10 + i.n), ...(i.reply ? { reply: i.reply } : {}) });
const action = (i: Item) => i.n === 1
  ? { type: 'choice', options: [{ id: 'green', label: 'Green' }, { id: 'blue', label: 'Blue' }], recommended: 'green', why: 'it goes with the hedge.' }
  : { type: 'choice', options: [{ id: 'approve', label: 'Approve', detail: 'the work starts at once.' }, { id: 'not-now', label: 'Not now' }], recommended: 'approve', why: 'nothing in it is open any more.' };
const round = (i: Item) => ({ id: i.id, etag: `${i.id}.v1`, state: i.state, waiting: i.waiting, ...(i.reply ? { reply: i.reply } : {}), ...(i.n === 1 ? {} : { request: { yes: ['approve'] } }),
  agenda: { title: i.title, premise: 'You asked for this last week.', context: '', whereWeAre: WHERE[i.n], links: { tasks: [], artifacts: [] }, rounds: [{ action: action(i), after: 'I start with it.' }] }, action: action(i) });
export const u3Answer = (request: TransportRequest): unknown => {
  if (WHO === '') return undefined;
  const { path, method } = request;
  const q = (request.query ?? {}) as Record<string, unknown>;
  if (method === 'GET' && path === '/v1/agenda/asks') {
    const states = String(q.state ?? 'open').split(',');
    const place = String(q.in ?? '');
    const rows = items.filter(i => (Array.isArray(q.state) ? (q.state as string[]).includes(i.state) : states.includes(i.state)) && (!place.startsWith('ferret:') || place === `ferret:${i.from}`) && (q.reply !== 'only' || i.reply !== undefined) && q.requests !== 'only').map(row);
    return json({ v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: ago(0) });
  }
  const ask = /^\/v1\/agenda\/asks\/(A\d)(\/tabs)?$/u.exec(path);
  if (ask !== null) {
    const i = items.find(each => each.id === ask[1]);
    if (i === undefined) return undefined;
    return ask[2] === undefined ? json({ ...row(i), version: 1, why: WHERE[i.n] }) : json({ v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: ago(0) });
  }
  const at = /^\/v1\/agendas\/(A\d)(\/talk|\/answer)?$/u.exec(path);
  if (at !== null) {
    const i = items.find(each => each.id === at[1]);
    if (i === undefined) return undefined;
    if (at[2] === undefined) return json(round(i));
    if (at[2] === '/talk') return json({ messages: [], next: null });
    return new Promise(resolve => setTimeout(() => {
      const body = request.body as { more?: string };
      i.waiting = 'ferret'; i.reply = { ferret: i.from, state: 'awaiting', at: new Date().toISOString() };
      if (body.more === undefined) i.state = 'answered';
      sessionStorage.setItem('u3', JSON.stringify(items));
      resolve(json(body.more === undefined ? { answered: true, told: i.from } : { added: true, told: i.from, send: 'x' }));
    }, LATE));
  }
  return undefined;
};
