import { describe, it } from 'bun:test';
import should from 'should';
import type { DaemonReply } from '../../src/lib/client.ts';
import { renewKeyOf } from '../../src/lib/entry/acp-renewal.ts';

const OK = { variable: 'OPENAI_API_KEY', token: 'fresh-token-123', expiresAt: '2026-12-09T20:00:00Z' };

function transport(answer: DaemonReply | Error) {
  const sent: { method: string; path: string; body: unknown; repeatable: boolean }[] = [];
  return {
    sent,
    send: async (request: { method: string; path: string; body?: unknown }, options: { repeatable: boolean }) => {
      sent.push({ method: request.method, path: request.path, body: request.body, repeatable: options.repeatable });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

describe('the ferret’s key renewal', () => {
  it('has none without a ferret id or a transport', () => {
    should(renewKeyOf(undefined, transport({ status: 200, body: OK }))).equal(undefined);
    should(renewKeyOf('ferret-1', undefined)).equal(undefined);
  });

  it('posts the one variable to the ferret’s own renewal route, once, never repeated, and returns the token', async () => {
    const t = transport({ status: 200, body: OK });
    const renew = renewKeyOf('ferret-1', t);
    should(await renew?.()).equal('fresh-token-123');
    should(t.sent).eql([
      {
        method: 'POST',
        path: '/v1/ferrets/ferret-1/chatgpt/token',
        body: { variable: 'OPENAI_API_KEY' },
        repeatable: false,
      },
    ]);
  });

  it('gives no key for a refusal, a sign-in that needs doing again, a limit, an odd answer or a dead daemon', async () => {
    for (const reply of [
      { status: 404, body: {} },
      { status: 409, body: {} },
      { status: 429, body: {} },
      { status: 200, body: { token: 'x' } },
      new Error('connect ECONNREFUSED fys_secret'),
    ])
      should(await renewKeyOf('ferret-1', transport(reply))?.()).equal(undefined);
  });
});
