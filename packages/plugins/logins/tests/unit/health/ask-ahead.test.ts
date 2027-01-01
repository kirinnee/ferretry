/**
 * Asking ahead (W1-21) on a fake clock, fake asks and fake sign-in flows: nothing asked before 30 minutes, ONE Request for several
 * due together in the refresher's order, a silent first notice and one buzz at 10 minutes, a Claude login's own
 * sign-in kept ready and reopened silently, no ask for a renewal that needs nobody, and no name, code or value in anything kept.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  AskAhead,
  type AskAheadAsks,
  type AskAheadFlows,
  askAheadAsks,
  ASK_AHEAD_PROBLEM,
  type FlowSeen,
  REMINDER_DEADLINE_MS,
} from '../../../daemon/lib/health/ask-ahead.ts';
import {
  ASK_AHEAD_MS,
  type AskItem,
  askWords,
  BUZZ_AT_MS,
  buzzKey,
  planAsk,
} from '../../../daemon/lib/health/ask-ahead-plan.ts';
import type { ExpiringLogin } from '../../../daemon/lib/health/health.ts';

const MIN = 60_000;
const NOW = Date.parse('2026-12-21T20:00:00.000Z');
const agent = (id: string, left: number, extra: Partial<AskItem> = {}): AskItem => ({
  group: 'agent',
  key: `agent:${id}`,
  loginId: id,
  label: id,
  expiresAt: NOW + left,
  ...extra,
});
const tool = (name: string, left: number, extra: Partial<AskItem> = {}): AskItem => ({
  group: 'tool',
  key: `tool:p1/${name}/work`,
  label: `${name} · work`,
  expiresAt: NOW + left,
  ...extra,
});

describe('planAsk (pure)', () => {
  it('asks exactly from 30 minutes before the expiry, and not at the lapse', () => {
    should(planAsk([agent('a', ASK_AHEAD_MS + 1)], NOW).items).eql([]);
    should(planAsk([agent('a', ASK_AHEAD_MS)], NOW).items).have.length(1);
    should(planAsk([agent('a', 1)], NOW).items).have.length(1);
    should(planAsk([agent('a', 0)], NOW).items).eql([]);
    should(planAsk([agent('a', -5 * MIN)], NOW).items).eql([]);
  });

  it('lists several in the refresher’s order (agent logins, tools, MCP), soonest first inside a group', () => {
    const plan = planAsk(
      [
        { ...tool('gh', 5 * MIN), group: 'mcp', key: 'mcp:slack' },
        tool('aws', 9 * MIN),
        agent('b', 20 * MIN),
        agent('a', 25 * MIN),
        tool('gcp', 3 * MIN),
      ],
      NOW,
    );
    should(plan.items.map(item => item.key)).eql([
      'agent:b',
      'agent:a',
      'tool:p1/gcp/work',
      'tool:p1/aws/work',
      'mcp:slack',
    ]);
    should(plan.expiresAt).equal(NOW + 3 * MIN);
  });

  it('the first notice is silent; an unresolved login buzzes once at 10 minutes despite a changed estimate', () => {
    const a = agent('a', BUZZ_AT_MS + MIN);
    should(planAsk([a], NOW).buzz).eql([]);
    const inside = agent('a', BUZZ_AT_MS);
    should(planAsk([inside], NOW).buzz).eql([inside]);
    should(planAsk([inside], NOW, new Set([buzzKey(inside)])).buzz).eql([]);
    // A renewed sign-in leaves the window; estimate drift inside it keeps the existing reminder identity.
    should(planAsk([{ ...inside, expiresAt: inside.expiresAt + 8 * 60 * MIN }], NOW).buzz).eql([]);
    should(planAsk([{ ...inside, expiresAt: NOW + 9 * MIN }], NOW, new Set([buzzKey(inside)])).buzz).eql([]);
  });

  it('the same list is the same signature, a changed list is not', () => {
    const one = planAsk([agent('a', 10 * MIN)], NOW).signature;
    should(planAsk([agent('a', 10 * MIN)], NOW + MIN - MIN).signature).equal(one);
    should(planAsk([agent('a', 10 * MIN), tool('aws', 12 * MIN)], NOW).signature).not.equal(one);
    should(planAsk([], NOW).signature).equal('');
  });

  it('the title names the sign-in, or the one that ends first and how many more', () => {
    const at = 'Wed, Dec 23, 3:05 PM PST';
    should(askWords([agent('claude-work', MIN)], at).title).equal("claude-work's sign-in ends soon");
    should(askWords([agent('a', 2 * MIN), tool('aws', MIN)], at).title).equal('aws · work and 1 more: sign in');
    const three = [agent('a', MIN), agent('b', 2 * MIN), tool('aws', 3 * MIN)];
    should(askWords(three, at).title).equal('a and 2 more: sign in');
    // A name of thirty letters stands whole, alone and with others.
    const long = agent('maple-garden-shop-main-account', MIN);
    should(askWords([long], at).title).equal("maple-garden-shop-main-account's sign-in ends soon");
    should(askWords([long, agent('b', 2 * MIN), agent('c', 3 * MIN)], at).title).equal(
      'maple-garden-shop-main-account and 2 more: sign in',
    );
    // A long name is cut, the words after it never are.
    should(askWords([agent('one-very-long-name-that-goes-on-and-on', MIN)], at).title).endWith("…'s sign-in ends soon");
    should(askWords([agent('a', MIN)], at).premise).equal(
      'Sign in again before Wed, Dec 23, 3:05 PM PST so ferrets keep working.',
    );
  });
});

type Raised = Parameters<AskAheadAsks['raiseRequest']>[0];
interface Fake {
  readonly clock: ReturnType<typeof fixedClock>;
  readonly ask: AskAhead;
  readonly raised: Raised[];
  readonly ended: Array<{ ref: string; reason: string }>;
  readonly pushes: string[];
  readonly delivered: string[];
  readonly flows: Array<{ op: string; loginId?: string; restart?: boolean; flowId?: string }>;
  readonly warns: string[];
  readonly logins: ExpiringLogin[];
  readonly tools: AskItem[];
  readonly state: {
    flow: FlowSeen['state'];
    asks: boolean;
    failRaise: boolean;
    failEnd: boolean;
    failPush: boolean;
    failFlow: boolean;
    resumed: boolean;
    durable: string[];
    pushAllowed: boolean;
    failPending: boolean;
    /** What the reminder sender does: answers yes, no or nothing (no sender), answers the wrong thing, throws or never answers. */
    sender: 'sent' | 'already' | 'none' | 'wrong' | 'throw' | 'hang';
  };
  pass(): Promise<void>;
}

function fake(): Fake {
  const clock = fixedClock('2026-12-21T20:00:00.000Z');
  const raised: Raised[] = [];
  const ended: Array<{ ref: string; reason: string }> = [];
  const pushes: string[] = [];
  const delivered: string[] = [];
  const flows: Fake['flows'] = [];
  const warns: string[] = [];
  const logins: ExpiringLogin[] = [];
  const tools: AskItem[] = [];
  const state = {
    flow: 'awaiting' as FlowSeen['state'],
    asks: true,
    failRaise: false,
    failEnd: false,
    failPush: false,
    failFlow: false,
    resumed: false,
    durable: [] as string[],
    pushAllowed: true,
    failPending: false,
    sender: 'sent' as 'sent' | 'already' | 'none' | 'wrong' | 'throw' | 'hang',
  };
  let nextAsk = 1;
  let nextFlow = 1;
  const asks: AskAheadAsks = {
    pending: async () => {
      if (state.failPending) throw new Error('durable Requests unavailable');
      return state.durable as never;
    },
    raiseRequest: async input => {
      if (state.failRaise) throw new Error('Asks fell over');
      raised.push(input);
      nextAsk += 1;
      return { id: `A${nextAsk}` as never, etag: 'e', joined: false, covered: false };
    },
    endRequest: async (ref, reason) => {
      if (state.failEnd) throw new Error('Asks fell over');
      ended.push({ ref, reason });
      return { ended: true };
    },
    requestPush: async ref => {
      if (state.failPush) throw new Error('Asks fell over');
      pushes.push(ref);
      return state.pushAllowed ? { push: true } : { push: false, reason: 'capped' };
    },
  };
  const flowApi: AskAheadFlows = {
    start: async (loginId, restart) => {
      if (state.failFlow) throw new Error('the harness would not start');
      flows.push({ op: 'start', loginId, restart });
      nextFlow += 1;
      return { flowId: `f${nextFlow}`, state: 'awaiting', resumed: state.resumed };
    },
    status: async flowId => {
      flows.push({ op: 'status', flowId });
      return { flowId, state: state.flow };
    },
    cancel: async flowId => {
      flows.push({ op: 'cancel', flowId });
    },
  };
  const ask = new AskAhead({
    daemonId: 'machine',
    push: async ref => {
      delivered.push(ref);
      switch (state.sender) {
        case 'already':
          return false;
        case 'none':
          return undefined;
        case 'wrong':
          return { token: 'sk-ant-THE-SENDERS-ANSWER' };
        case 'throw':
          throw new Error('sk-ant-THE-SENDERS-ERROR');
        case 'hang':
          return await new Promise<never>(() => undefined);
        default:
          return true;
      }
    },
    asks: () => (state.asks ? asks : undefined),
    agent: async () => logins,
    labelOf: async id => (id === 'nameless' ? undefined : `name-${id}`),
    tools: () => tools,
    flows: () => flowApi,
    clock,
    warn: (message, fields) => {
      warns.push(`${message} ${JSON.stringify(fields ?? {})}`);
    },
  });
  return {
    clock,
    ask,
    raised,
    ended,
    pushes,
    delivered,
    flows,
    warns,
    logins,
    tools,
    state,
    pass: async () => await ask.pass(new AbortController().signal),
  };
}

const expiring = (id: string, left: number): ExpiringLogin => ({ id, harness: 'claude', expiresAt: NOW + left });

describe('AskAhead: one Request, silent first, one buzz', () => {
  it('delivers one push only when Asks permits it', async () => {
    const f = fake();
    f.logins.push(expiring('a', 11 * MIN));
    await f.pass();
    should(f.delivered).eql([]);
    await f.clock.advance(MIN);
    await f.pass();
    await f.pass();
    should(f.delivered).eql(['A2']);
    const held = fake();
    held.state.pushAllowed = false;
    held.logins.push(expiring('a', 9 * MIN));
    await held.pass();
    should(held.delivered).eql([]);
  });

  it('appears in Requests and names each login with only when it ends, and writes no link', async () => {
    const f = fake();
    f.logins.push(expiring('work', 20 * MIN), expiring('home', 25 * MIN));
    await f.pass();
    should(f.raised[0]?.urgency).equal(3);
    const lines = (f.raised[0]?.context ?? '').split('\n');
    should(lines.filter(line => /^- .+: ends about [^.]+\.$/u.test(line))).have.length(2);
    should(f.raised[0]?.context).not.containEql('](');
    should(f.raised[0]?.context).not.containEql('/d/');
    should(f.pushes).eql([]);
  });

  it('closes a durable renewal Request after renewal while the daemon was down', async () => {
    const f = fake();
    f.state.durable.push('A91');
    await f.pass();
    should(f.ended).eql([{ ref: 'A91', reason: 'resolved' }]);
    should(f.raised).eql([]);
  });

  it('ends the old durable list before asking about a different due login', async () => {
    const f = fake();
    f.state.durable.push('A91');
    f.logins.push(expiring('different', 20 * MIN));
    await f.pass();
    should(f.ended).eql([{ ref: 'A91', reason: 'cleared' }]);
    should(f.raised).have.length(1);
    should(f.raised[0]?.context).containEql('name-different');
    await f.pass();
    should(f.ended).have.length(1);
  });

  it('keeps the first notification on a live Request across 400 ms jitter at a rounded-minute boundary', async () => {
    const f = fake();
    f.tools.push(tool('aws', 9 * MIN + 29_800));
    await f.pass();
    await f.clock.advance(MIN + 400);
    f.tools[0] = tool('aws', 9 * MIN + 30_200);
    await f.pass();
    should(f.raised).have.length(1);
    should(f.ended).eql([]);
    should(f.pushes).have.length(1);
    should(f.delivered).eql(['A2']);
  });

  it('nothing before 30 minutes; at 30 minutes ONE Request, silent, with the Request fields of an owner-only wait', async () => {
    const f = fake();
    f.logins.push(expiring('a', 31 * MIN));
    await f.pass();
    should(f.raised).eql([]);
    await f.clock.advance(MIN);
    await f.pass();
    should(f.raised).have.length(1);
    const [request] = f.raised;
    should(request?.request.place).equal('request');
    should(request?.request.problemKey).equal(ASK_AHEAD_PROBLEM);
    should(request?.request.default).equal('park');
    should(request?.request.expiresAt).equal(new Date(NOW + 31 * MIN).toISOString());
    should(request?.title).equal("name-a's sign-in ends soon");
    should(request?.premise).equal('Sign in again before Mon, Dec 21, 12:31 PM PST so ferrets keep working.');
    should(request?.round.action.type).equal('got-it');
    should(f.pushes).eql([]);
    await f.pass();
    await f.pass();
    should(f.raised).have.length(1);
  });

  it('words the Request so the owner understands it, even for the longest login names', async () => {
    const f = fake();
    f.logins.push(expiring('a-very-long-sign-in-name-that-keeps-going-and-going-for-a-while-and-more', 20 * MIN));
    f.logins.push(expiring('b', 25 * MIN));
    await f.pass();
    const [request] = f.raised;
    if (request === undefined) throw new Error('no Request was raised');
    checkNoticeWords({
      title: request.title,
      why: request.premise,
      ...(request.context === undefined ? {} : { context: request.context }),
    });
    should(request.context).containEql('Dec 21, 12:');
    should(request.context).not.containEql('Pacific');
  });

  it('buzzes once at 10 minutes left, however many passes follow', async () => {
    const f = fake();
    f.logins.push(expiring('a', 12 * MIN));
    await f.pass();
    should(f.pushes).eql([]);
    await f.clock.advance(2 * MIN);
    await f.pass();
    should(f.pushes).eql(['A2']);
    await f.clock.advance(MIN);
    await f.pass();
    await f.pass();
    should(f.pushes).eql(['A2']);
  });

  it('several due together are ONE Request in order, and a replacement has its own reminder identity', async () => {
    const f = fake();
    f.tools.push(tool('aws', 9 * MIN));
    f.logins.push(expiring('b', 20 * MIN));
    await f.pass();
    should(f.raised).have.length(1);
    should(f.raised[0]?.title).equal('aws · work and 1 more: sign in');
    should((f.raised[0]?.context ?? '').indexOf('name-b')).be.below((f.raised[0]?.context ?? '').indexOf('aws · work'));
    should(f.pushes).eql(['A2']);
    // A third comes due: the reminder for the replacement must point at that live Request.
    f.logins.push(expiring('c', 25 * MIN));
    await f.pass();
    should(f.ended).eql([{ ref: 'A2', reason: 'cleared' }]);
    should(f.raised).have.length(2);
    should(f.raised[1]?.title).equal('aws · work and 2 more: sign in');
    should(f.pushes).eql(['A2', 'A3']);
    should(f.delivered).eql(['A2', 'A3']);
    await f.pass();
    should(f.pushes).eql(['A2', 'A3']);
  });

  it('the Request’s words name no code and no URL', async () => {
    const f = fake();
    f.logins.push(expiring('nameless', 20 * MIN));
    await f.pass();
    const text = JSON.stringify(f.raised);
    should(text).not.match(/https?:\/\//u);
    should(text).containEql('nameless');
  });

  it('two that end together are listed by key, the same way every pass', () => {
    const a = tool('aws', 10 * MIN);
    const b = tool('gcp', 10 * MIN);
    should(planAsk([b, a], NOW).items.map(item => item.key)).eql([a.key, b.key]);
    should(planAsk([a, b], NOW).items.map(item => item.key)).eql([a.key, b.key]);
  });

  it('lists each due login and tool exactly once in the single Request', async () => {
    const f = fake();
    f.logins.push(expiring('a', 20 * MIN), expiring('b', 22 * MIN));
    f.tools.push(tool('aws', 25 * MIN));
    await f.pass();
    await f.pass();
    should(f.raised).have.length(1);
    should(f.ask.asked.map(item => item.key)).eql(['agent:a', 'agent:b', 'tool:p1/aws/work']);
  });

  it('nothing needs a person (no item): nothing is asked, and no flow is started', async () => {
    const f = fake();
    await f.pass();
    should(f.raised).eql([]);
    should(f.flows).eql([]);
    should(f.ended).eql([]);
  });

  it('the Request ends when its sign-ins are renewed (resolved) or one lapsed (cleared), and what was buzzed is forgotten', async () => {
    const f = fake();
    f.logins.push(expiring('a', 8 * MIN));
    await f.pass();
    should(f.pushes).have.length(1);
    // signed in: a new far expiry, so nothing is listed any more
    f.logins.splice(0, f.logins.length, expiring('a', 8 * 60 * MIN));
    await f.pass();
    should(f.ended).eql([{ ref: 'A2', reason: 'resolved' }]);
    // the next expiry buzzes again
    await f.clock.advance(8 * 60 * MIN - 9 * MIN);
    f.logins.splice(0, f.logins.length, { id: 'a', harness: 'claude', expiresAt: f.clock.nowMs() + 9 * MIN });
    await f.pass();
    should(f.pushes).have.length(2);
    // it lapses
    await f.clock.advance(10 * MIN);
    await f.pass();
    should(f.ended.at(-1)).eql({ ref: 'A3', reason: 'cleared' });
  });
});

describe('AskAhead: a Claude login’s own sign-in is kept ready', () => {
  it('never cancels a flow resumed from the owner', async () => {
    const f = fake();
    f.state.resumed = true;
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    f.logins.length = 0;
    await f.pass();
    should(f.flows.filter(flow => flow.op === 'cancel')).eql([]);
  });

  it('starts it once, picks it up as it stands, and cancels it when the login leaves the list (signed in elsewhere)', async () => {
    const f = fake();
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    should(f.flows).eql([{ op: 'start', loginId: 'a', restart: false }]);
    await f.pass();
    should(f.flows.filter(flow => flow.op === 'start')).have.length(1);
    f.logins.length = 0;
    await f.pass();
    should(f.flows.at(-1)).eql({ op: 'cancel', flowId: 'f2' });
  });

  it('reopens it SILENTLY when its window closed: a restart, no new Request, no push', async () => {
    const f = fake();
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    f.state.flow = 'failed';
    await f.pass();
    should(f.flows.filter(flow => flow.op === 'start')).eql([
      { op: 'start', loginId: 'a', restart: false },
      { op: 'start', loginId: 'a', restart: false },
    ]);
    should(f.raised).have.length(1);
    should(f.pushes).eql([]);
    f.state.flow = 'complete';
    await f.pass();
    should(f.flows.filter(flow => flow.op === 'start')).have.length(2);
  });

  it('a flow that is no longer known is started again; a harness that will not start is said once, by the login, never every minute', async () => {
    const f = fake();
    f.state.failFlow = true;
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    await f.pass();
    await f.pass();
    should(f.warns.filter(warn => warn.includes('could not be started ahead'))).eql([
      'a sign-in could not be started ahead {"login":"a"}',
    ]);
    should(f.raised).have.length(1);
  });

  it('tools are never started by the machine', async () => {
    const f = fake();
    f.tools.push(tool('aws', 20 * MIN));
    await f.pass();
    should(f.flows).eql([]);
    should(f.raised).have.length(1);
  });
});

describe('AskAhead: trouble never stops a pass', () => {
  it('does not buzz the stale Request or consume a newly due login’s reminder across failed close and raise retries', async () => {
    const f = fake();
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    f.logins.push(expiring('b', 9 * MIN));
    f.state.failEnd = true;
    await f.pass();
    should(f.raised).have.length(1);
    should(f.ask.asked.map(item => item.loginId)).eql(['a']);
    should(f.pushes).eql([]);
    should(f.delivered).eql([]);
    f.state.failEnd = false;
    f.state.failRaise = true;
    await f.pass();
    should(f.raised).have.length(1);
    should(f.pushes).eql([]);
    f.state.failRaise = false;
    await f.pass();
    should(f.raised).have.length(2);
    should(f.ask.asked.map(item => item.loginId)).eql(['b', 'a']);
    should(f.pushes).eql(['A3']);
    should(f.delivered).eql(['A3']);
    await f.pass();
    should(f.pushes).eql(['A3']);
  });

  it('retries durable reconciliation without raising a list over stale or unread Requests', async () => {
    const f = fake();
    f.state.durable.push('A91');
    f.state.failPending = true;
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    await f.pass();
    should(f.raised).eql([]);
    should(f.warns.filter(warn => warn.includes('reconciled'))).have.length(1);
    f.state.failPending = false;
    f.state.failEnd = true;
    await f.pass();
    should(f.raised).eql([]);
    f.state.failEnd = false;
    await f.pass();
    should(f.raised).have.length(1);
  });

  it('a Request that cannot be raised is said once and tried again', async () => {
    const f = fake();
    f.state.failRaise = true;
    f.logins.push(expiring('a', 20 * MIN));
    await f.pass();
    await f.pass();
    should(f.warns.filter(warn => warn.includes('could not be raised'))).have.length(1);
    f.state.failRaise = false;
    await f.pass();
    should(f.raised).have.length(1);
  });

  it('a Request that cannot be ended, and a push that cannot be asked for, are said once', async () => {
    const f = fake();
    f.state.failEnd = true;
    f.state.failPush = true;
    f.logins.push(expiring('a', 8 * MIN));
    await f.pass();
    should(f.warns.filter(warn => warn.includes('push could not be asked for'))).have.length(1);
    f.logins.length = 0;
    await f.pass();
    f.logins.push(expiring('a', 8 * MIN));
    await f.pass();
    f.logins.length = 0;
    await f.pass();
    should(f.warns.filter(warn => warn.includes('could not be ended'))).have.length(1);
  });

  it('a build with no Requests asks nothing; an aborted pass does nothing; a logins list that throws counts as none', async () => {
    const f = fake();
    f.logins.push(expiring('a', 8 * MIN));
    f.state.asks = false;
    await f.pass();
    should(f.raised).eql([]);
    f.state.asks = true;
    const aborted = new AbortController();
    aborted.abort();
    await f.ask.pass(aborted.signal);
    should(f.raised).eql([]);
    const g = new AskAhead({
      daemonId: 'machine',
      push: async () => undefined,
      asks: () => undefined,
      agent: async () => {
        throw new Error('no');
      },
      labelOf: async () => undefined,
      tools: () => [],
      flows: () => undefined,
      clock: f.clock,
      warn: () => undefined,
    });
    await g.pass(new AbortController().signal);
    should(g.asked).eql([]);
  });

  it('a label that cannot be read falls back to the login’s id; no flow port means nothing is kept ready', async () => {
    const f = fake();
    const raised: Raised[] = [];
    const g = new AskAhead({
      daemonId: 'machine',
      push: async () => undefined,
      asks: () => ({
        pending: async () => [],
        raiseRequest: async input => {
          raised.push(input);
          return { id: 'A9' as never, etag: 'e', joined: true, covered: false };
        },
        endRequest: async () => ({ ended: true }),
        requestPush: async () => ({ push: true }),
      }),
      agent: async () => [expiring('lonely', 20 * MIN)],
      labelOf: async () => {
        throw new Error('no list');
      },
      tools: () => [],
      flows: () => undefined,
      clock: f.clock,
      warn: () => undefined,
    });
    await g.pass(new AbortController().signal);
    should(raised[0]?.context).containEql('lonely');
    should(g.asked.map(item => item.key)).eql(['agent:lonely']);
  });
});

describe('askAheadAsks', () => {
  it('pages the durable agendas and selects only Logins unended Requests with the exact problem key', async () => {
    const queries: unknown[] = [];
    const read: string[] = [];
    const api = {
      find: async (query: { cursor?: string }) => {
        queries.push(query);
        return query.cursor === undefined
          ? {
              rows: [
                { id: 'A1', raiser: 'logins' },
                { id: 'A2', raiser: 'elsewhere' },
                { id: 'A3', raiser: 'logins' },
              ],
              next: 'page-2',
            }
          : {
              rows: [
                { id: 'A4', raiser: 'logins' },
                { id: 'A5', raiser: 'logins' },
              ],
              next: null,
            };
      },
      readAgenda: async (id: string) => {
        read.push(id);
        return id === 'A5'
          ? undefined
          : {
              request: {
                problemKey: id === 'A3' ? 'different-problem' : ASK_AHEAD_PROBLEM,
                ...(id === 'A4' ? { ended: { at: 'now', reason: 'resolved' } } : {}),
              },
            };
      },
      raiseRequest: async () => undefined,
      endRequest: async () => undefined,
      requestPush: async () => undefined,
    } as unknown as AsksApiV2;
    should(await askAheadAsks(api)?.pending()).eql(['A1']);
    should(queries).have.length(2);
    should(read).eql(['A1', 'A3', 'A4', 'A5']);
  });

  it('is undefined without the Request members and passes each call through with them', async () => {
    should(askAheadAsks(undefined)).be.undefined();
    should(askAheadAsks({} as AsksApiV2)).be.undefined();
    const seen: string[] = [];
    const api = {
      find: async () => ({ rows: [], next: null }),
      readAgenda: async () => undefined,
      raiseRequest: async () => {
        seen.push('raise');
        return { id: 'A1', etag: 'e', joined: false, covered: false };
      },
      endRequest: async () => {
        seen.push('end');
        return { ended: true };
      },
      requestPush: async () => {
        seen.push('push');
        return { push: true };
      },
    } as unknown as AsksApiV2;
    const asks = askAheadAsks(api);
    should(await asks?.pending()).eql([]);
    await asks?.raiseRequest({} as never, { requestId: 'r' });
    await asks?.endRequest('A1' as never, 'resolved', { requestId: 'r' });
    await asks?.requestPush('A1' as never);
    should(seen).eql(['raise', 'end', 'push']);
  });
});

describe('AskAhead: the reminder sender is bounded and read strictly', () => {
  const tick = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const due = (): Fake => {
    const f = fake();
    f.logins.push(expiring('a', 9 * MIN));
    return f;
  };
  const said = (f: Fake, part: string) => f.warns.filter(warn => warn.includes(part));

  it('a yes, a no (this key was already sent) and no sender at all are all quiet', async () => {
    for (const sender of ['sent', 'already', 'none'] as const) {
      const f = due();
      f.state.sender = sender;
      await f.pass();
      should(f.delivered).have.length(1);
      should(f.warns).eql([]);
    }
  });

  it('a sender that never answers costs the pass its deadline and nothing more, and is named once', async () => {
    const f = due();
    f.state.sender = 'hang';
    let done = false;
    const pass = f.pass().then(() => {
      done = true;
    });
    await tick();
    should(done).be.false();
    await f.clock.advance(REMINDER_DEADLINE_MS);
    await tick();
    should(done).be.true();
    await pass;
    should(said(f, 'did not answer in time')).have.length(1);
    should(said(f, 'did not answer in time')[0]).containEql('"source":"agenda"');
    // the Request itself was raised and the group is still usable
    should(f.raised).have.length(1);
    await f.pass();
    should(said(f, 'did not answer in time')).have.length(1);
  });

  it('a sender that answers anything but a yes or a no is named once and its answer is never said', async () => {
    const f = due();
    f.state.sender = 'wrong';
    await f.pass();
    await f.pass();
    should(said(f, 'answered something Logins does not accept')).have.length(1);
    should(said(f, 'answered something')[0]).containEql('"source":"agenda"');
    should(f.warns.join('\n')).not.containEql('sk-ant');
  });

  it('a sender that throws is said as before, once, and never with what it threw', async () => {
    const f = due();
    f.state.sender = 'throw';
    await f.pass();
    should(said(f, 'push could not be asked for')).have.length(1);
    should(f.warns.join('\n')).not.containEql('sk-ant');
    should(f.raised).have.length(1);
  });
});
