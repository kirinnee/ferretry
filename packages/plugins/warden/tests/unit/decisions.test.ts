/**
 * E13: the decision port's engine. A fake authorizer stands in for the kernel's sender, so every path is read from what was
 * SENT and what came BACK: not named means nothing leaves; the text is masked first; the hour's allowance holds; a failure
 * of any kind is `null` (no answer), never a verdict.
 */
import { describe, expect, test } from 'bun:test';
import type { DecisionApiFile, DecisionRequest } from '../../contract/index.ts';
import { CallBudget, WardenDecisions } from '../../daemon/lib/decisions.ts';
import type { AuthorizedOutcome, OutboundAuthorizerPort } from '../../daemon/lib/jev-ports.ts';

const HOUR = 60 * 60 * 1000;
/** The block as an owner who turned the port on writes it; `jev.key` is the rig's own switch (`jev`, default named). */
const NAMED: DecisionApiFile = { enabled: true, cheapModel: 'jev-small' };

const request = (over: Partial<DecisionRequest> = {}): DecisionRequest => ({
  case: 'watch',
  text: 'build failed with token SECRET-1',
  context: { question: 'Wake the lead?', facts: { probe: 'command', checks: 4 } },
  ...over,
});

const reply = (choice: string, confidence: number): AuthorizedOutcome => ({
  kind: 'completion',
  payload: { model: 'jev-latest', answers: { wake: { choice, confidence } }, usage: { input_tokens: 10 } },
});

function rig(options: { file?: DecisionApiFile | undefined; jev?: boolean; outcome?: AuthorizedOutcome | Error } = {}) {
  const sent: { name: string; hosts: readonly string[]; url: string; body: string; model: unknown }[] = [];
  const warned: string[] = [];
  const warnedDetail: Record<string, string>[] = [];
  let now = 0;
  const authorizer: OutboundAuthorizerPort = {
    send: async (name, hosts, call) => {
      const body = call.body ?? '';
      sent.push({ name, hosts, url: call.url, body, model: (JSON.parse(body) as { model: unknown }).model });
      if (options.outcome instanceof Error) throw options.outcome;
      return options.outcome ?? reply('yes', 0.95);
    },
  };
  const decisions = new WardenDecisions({
    config: () => ('file' in options ? options.file : NAMED),
    jevKeyNamed: () => options.jev ?? true,
    authorizer,
    stopwatch: { monotonicMs: () => 0 },
    redactor: { batch: async work => await work({ text: async text => text.replaceAll('SECRET-1', '[masked]') }) },
    budget: new CallBudget(() => now),
    warn: (what, detail) => {
      warned.push(what);
      warnedDetail.push({ ...detail });
    },
  });
  return { decisions, sent, warned, warnedDetail, advance: (ms: number) => (now += ms) };
}

describe('the decision port: what is asked', () => {
  test('a named key asks Jev with the configured endpoint, model and host, and the text is masked first', async () => {
    const { decisions, sent } = rig();
    expect(await decisions.decide(request())).toEqual({ verdict: 'wake', confidence: 0.95 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe('JEV_API_KEY');
    expect(sent[0]?.url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(sent[0]?.hosts).toEqual(['api.typesafe.ai']);
    expect(sent[0]?.model).toBe('jev-latest');
    expect(sent[0]?.body).toContain('[masked]');
    expect(sent[0]?.body).not.toContain('SECRET-1');
  });

  test('a configured endpoint, model and host are used', async () => {
    const { decisions, sent } = rig({
      file: { ...NAMED, endpoint: 'https://example.test/ask', model: 'jev-big' },
    });
    await decisions.decide(request());
    expect(sent[0]).toMatchObject({ url: 'https://example.test/ask', hosts: ['example.test'], model: 'jev-big' });
  });

  test('a "no" answer is quiet', async () => {
    const { decisions } = rig({ outcome: reply('no', 0.9) });
    expect(await decisions.decide(request())).toEqual({ verdict: 'quiet', confidence: 0.9 });
  });
});

describe('the decision port: the tiers of a command prompt', () => {
  const command = (): DecisionRequest => request({ case: 'command', text: 'Command: ls' });

  test('the smart tier asks the model the owner named, and says what a yes means for a command', async () => {
    const { decisions, sent } = rig({ file: { ...NAMED, smartModel: 'jev-smart' } });
    expect(await decisions.decideAs(command(), 'smart')).toEqual({ verdict: 'wake', confidence: 0.95 });
    expect(sent[0]?.model).toBe('jev-smart');
    expect(sent[0]?.body).toContain('Unsafe or unclear');
    expect(sent[0]?.body).toContain('Safe: the command only reads');
    expect(sent[0]?.body).not.toContain('must hear about now');
  });

  test('with no smart model named it sends nothing and has no answer; the API tier is the ordinary one', async () => {
    const { decisions, sent } = rig();
    expect(await decisions.decideAs(command(), 'smart')).toBeNull();
    expect(sent).toHaveLength(0);
    expect(await decisions.decideAs(command(), 'api')).toEqual({ verdict: 'wake', confidence: 0.95 });
    expect(sent[0]?.model).toBe('jev-latest');
  });

  test('a smart answer below the handoff confidence is no answer', async () => {
    const { decisions } = rig({ file: { ...NAMED, smartModel: 'jev-smart' }, outcome: reply('no', 0.5) });
    expect(await decisions.decideAs(command(), 'smart')).toBeNull();
  });
});

describe('the decision port: no answer is null', () => {
  test('no decisionApi block, or one the owner did not turn on, sends nothing even with the key named', async () => {
    for (const file of [
      undefined,
      {},
      { cheapModel: 'jev-small' },
      { enabled: false, cheapModel: 'jev-small' },
    ] as const) {
      const { decisions, sent } = rig({ file });
      expect(await decisions.decide(request())).toBeNull();
      expect(await decisions.decideCheap(request())).toBeNull();
      expect(sent).toEqual([]);
    }
  });

  test('decisionApi enabled but jev.key not named: no answer and nothing sent (the key is named in one place only)', async () => {
    const { decisions, sent } = rig({ file: NAMED, jev: false });
    expect(await decisions.decide(request())).toBeNull();
    expect(await decisions.decideCheap(request())).toBeNull();
    expect(sent).toEqual([]);
  });

  test('jev.key named and decisionApi off: no answer; both: it asks', async () => {
    const off = rig({ file: undefined, jev: true });
    expect(await off.decisions.decide(request())).toBeNull();
    expect(off.sent).toEqual([]);
    const on = rig({ file: { enabled: true }, jev: true });
    expect(await on.decisions.decide(request())).toEqual({ verdict: 'wake', confidence: 0.95 });
    expect(on.sent).toHaveLength(1);
  });

  test('a request that does not parse (text over the bound, an unknown case) sends nothing and is warned once, without its text', async () => {
    const { decisions, sent, warned, warnedDetail } = rig();
    expect(await decisions.decide(request({ text: 'x'.repeat(16 * 1024 + 1) }))).toBeNull();
    expect(await decisions.decide({ ...request(), case: 'other' } as unknown as DecisionRequest)).toBeNull();
    expect(sent).toEqual([]);
    expect(warned).toEqual(['a decision request was refused', 'a decision request was refused']);
    expect(warnedDetail).toEqual([{ paths: 'text' }, { paths: 'case' }]);
  });

  test('an answer below the handoff confidence is handed on; at it is kept', async () => {
    expect(await rig({ outcome: reply('yes', 0.79) }).decisions.decide(request())).toBeNull();
    expect(await rig({ outcome: reply('yes', 0.8) }).decisions.decide(request())).toEqual({
      verdict: 'wake',
      confidence: 0.8,
    });
    const raised = rig({ file: { ...NAMED, handoffConfidence: 0.9 }, outcome: reply('no', 0.85) });
    expect(await raised.decisions.decide(request())).toBeNull();
  });

  test('a refusal, a status, a timeout, an unreadable or a half answer is null', async () => {
    const outcomes: AuthorizedOutcome[] = [
      { kind: 'secret_missing' },
      { kind: 'refused' },
      { kind: 'status', status: 429, retryAfterSeconds: 1 },
      { kind: 'timeout' },
      { kind: 'unreachable' },
      { kind: 'completion', payload: { answers: {} } },
      { kind: 'completion', payload: 'not json' },
      reply('maybe', 0.9),
    ];
    for (const outcome of outcomes) expect(await rig({ outcome }).decisions.decide(request())).toBeNull();
  });

  test('a sender that throws is null and is said once', async () => {
    const { decisions, warned } = rig({ outcome: new Error('boom') });
    expect(await decisions.decide(request())).toBeNull();
    expect(warned).toEqual(['a decision could not be asked']);
  });

  test('a redactor that fails sends nothing', async () => {
    const warned: string[] = [];
    let sent = 0;
    const decisions = new WardenDecisions({
      config: () => NAMED,
      jevKeyNamed: () => true,
      authorizer: {
        send: async () => {
          sent += 1;
          return reply('yes', 0.9);
        },
      },
      stopwatch: { monotonicMs: () => 0 },
      redactor: {
        batch: async () => {
          throw new Error('vault damaged');
        },
      },
      budget: new CallBudget(() => 0),
      warn: what => warned.push(what),
    });
    expect(await decisions.decide(request())).toBeNull();
    expect(sent).toBe(0);
    expect(warned).toHaveLength(1);
  });
});

describe('the cheap model', () => {
  test('is asked with its own model, and its answer is returned whatever its confidence (the caller has its own floor)', async () => {
    const { decisions, sent } = rig({ outcome: reply('no', 0.3) });
    expect(await decisions.decideCheap(request())).toEqual({ verdict: 'quiet', confidence: 0.3 });
    expect(sent[0]?.model).toBe('jev-small');
  });

  test('with no cheap model named it answers nothing and sends nothing', async () => {
    const { decisions, sent } = rig({ file: { enabled: true } });
    expect(await decisions.decideCheap(request())).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe('the hour’s allowance', () => {
  test('callsPerHour holds across both questions, and a slid hour frees it', async () => {
    const { decisions, sent, advance } = rig({ file: { ...NAMED, callsPerHour: 2 } });
    expect(await decisions.decide(request())).not.toBeNull();
    expect(await decisions.decideCheap(request())).not.toBeNull();
    expect(await decisions.decide(request())).toBeNull();
    expect(sent).toHaveLength(2);
    advance(HOUR);
    expect(await decisions.decide(request())).not.toBeNull();
    expect(sent).toHaveLength(3);
  });

  test('a refused ask costs nothing: the default allowance is 60', async () => {
    const { decisions, sent } = rig();
    for (let i = 0; i < 70; i += 1) await decisions.decide(request());
    expect(sent).toHaveLength(60);
  });
});
