import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId, WorkRuleEvent } from '../../../../../contract/index.ts';
import { hookAskRoutes } from '../../../../../daemon/lib/runtime/mounts/hook-ask.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';

const ASK = 'POST /v1/ferrets/hook-ask';

const world = (options: { readonly admit?: boolean; readonly word?: string } = {}) => {
  const asked: Array<readonly [string, WorkRuleEvent]> = [];
  const routes = hookAskRoutes({
    ferretOf: call => {
      const caller = call.request.headers.get('x-caller');
      return typeof caller === 'string' ? (caller as FerretId) : undefined;
    },
    knows: ferret => ferret === 'f1',
    admit: () => options.admit ?? true,
    word: async (ferret, event) => {
      asked.push([ferret, event]);
      return options.word;
    },
  });
  const send = (body: unknown, caller?: string) =>
    routes[ASK](
      requestOf({ method: 'POST', body, ...(caller === undefined ? {} : { headers: { 'x-caller': caller } }) }),
    );
  return { asked, send };
};

describe('a harness hook’s question about its own ferret', () => {
  it('should answer with the hook’s own output, about the ferret whose credential asked', async () => {
    const { asked, send } = world({ word: 'triage first' });
    const response = await send({ event: 'hand-over' }, 'f1');
    should(response.status).equal(200);
    should(jsonOf(response)).eql({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'triage first',
      },
    });
    should(asked).eql([['f1', 'hand-over']]);
  });

  it('should answer nothing at all when there is no word', async () => {
    should(jsonOf(await world().send({ event: 'prompt' }, 'f1'))).eql({});
  });

  it('should answer nothing over the limit, and never refuse for it: counting stops no commit', async () => {
    const { asked, send } = world({ admit: false, word: 'triage first' });
    const response = await send({ event: 'hand-over' }, 'f1');
    should([response.status, jsonOf(response)]).eql([200, {}]);
    should(asked).eql([]);
  });

  it('should take one word and no more: a command, a message, a ferret or a time in the body is refused', async () => {
    const { asked, send } = world({ word: 'x' });
    for (const body of [
      {},
      { event: 'commit' },
      { event: 'hand-over', command: 'git commit -m "secret"' },
      { event: 'prompt', message: 'fix it' },
      { event: 'prompt', ferret: 'f2' },
    ])
      should(await refusalOf(send(body, 'f1'))).eql({ status: 400, code: 'invalid_request' });
    should(asked).eql([]);
  });

  it('should refuse a call with no ferret behind it, and one of a ferret the daemon does not hold', async () => {
    const { send } = world();
    should(await refusalOf(send({ event: 'prompt' }))).eql({ status: 403, code: 'not_a_ferret' });
    should(await refusalOf(send({ event: 'prompt' }, 'f2'))).eql({ status: 404, code: 'not-found' });
  });
});
