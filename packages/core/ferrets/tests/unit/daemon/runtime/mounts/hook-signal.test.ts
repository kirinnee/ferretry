import { describe, it } from 'bun:test';
import should from 'should';
import { type FerretId, type FerretSignalKind } from '../../../../../contract/index.ts';
import { hookSignalRoutes } from '../../../../../daemon/lib/runtime/mounts/hook-signal.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';

const REPORT = 'POST /v1/ferrets/hook-event';
const own = (name: string) => name as FerretId;

/** The mount over a world of known ferrets, recording every report that reached the hook. */
function world(
  options: { readonly known?: readonly string[]; readonly admit?: (conversationReport: boolean) => boolean } = {},
) {
  const reports: Array<readonly [string, FerretSignalKind]> = [];
  const conversations: Array<readonly [string, string]> = [];
  const windows: boolean[] = [];
  const routes = hookSignalRoutes({
    // The credential decides: a call carries the ferret it was made by in `x-caller`, and a person carries none.
    ferretOf: call => {
      const caller = call.request.headers.get('x-caller');
      return typeof caller === 'string' ? own(caller) : undefined;
    },
    knows: ferret => (options.known ?? ['f1', 'f2']).includes(ferret),
    admit: (_ferret, conversationReport) => {
      windows.push(conversationReport);
      return (options.admit ?? (() => true))(conversationReport);
    },
    report: (ferret, kind) => reports.push([ferret, kind]),
    conversation: (ferret, conversation) => conversations.push([ferret, conversation]),
  });
  const send = (body: unknown, caller?: string) =>
    routes[REPORT](
      requestOf({ method: 'POST', body, ...(caller === undefined ? {} : { headers: { 'x-caller': caller } }) }),
    );
  return { reports, conversations, windows, send };
}

describe('a harness hook’s report about its own ferret', () => {
  it('should tell the hook which kind of report it was, about the ferret whose credential made it', async () => {
    const { reports, send } = world();

    const response = await send({ kind: 'turn-done' }, 'f1');

    should(response.status).equal(202);
    should(jsonOf(response)).eql({ taken: true });
    should(reports).eql([['f1', 'turn-done']]);
  });

  it('should refuse a call that is no ferret’s: a person speaks for a ferret through `fy signal`, not here', async () => {
    const { reports, send } = world();

    should(await refusalOf(send({ kind: 'turn-done' }))).eql({ status: 403, code: 'not_a_ferret' });
    should(reports).eql([]);
  });

  it('should refuse a body that names a ferret, whoever it names, and tell nobody', async () => {
    const { reports, send } = world();

    for (const body of [
      { kind: 'turn-done', ferret: 'f2' },
      { kind: 'turn-done', ferretId: 'f2' },
      { kind: 'turn-done', at: '2026-12-17T00:00:00.000Z' },
      { kind: 'turn-done', message: 'rm -rf the home folder' },
    ])
      should(await refusalOf(send(body, 'f1'))).eql({ status: 400, code: 'invalid_request' });
    should(reports).eql([]);
  });

  it('should refuse a kind it does not know and a body that is not JSON', async () => {
    const { reports, send } = world();

    should(await refusalOf(send({ kind: 'hello' }, 'f1'))).eql({ status: 400, code: 'invalid_request' });
    should(await refusalOf(send({}, 'f1'))).eql({ status: 400, code: 'invalid_request' });
    should(await refusalOf(send('not json', 'f1'))).eql({ status: 400, code: 'invalid_json' });
    should(reports).eql([]);
  });

  it('should answer 404 for a ferret the daemon does not hold', async () => {
    const { reports, send } = world({ known: ['f2'] });

    should(await refusalOf(send({ kind: 'turn-done' }, 'f1'))).eql({ status: 404, code: 'not-found' });
    should(reports).eql([]);
  });

  it('should answer 429 over the rate limit and tell nobody', async () => {
    const { reports, send } = world({ admit: () => false });

    should(await refusalOf(send({ kind: 'turn-done' }, 'f1'))).eql({ status: 429, code: 'hook_rate_limited' });
    should(reports).eql([]);
  });

  it('should take a conversation report as a conversation, never as a signal, in a rate window of its own', async () => {
    const { reports, conversations, windows, send } = world();
    const id = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

    const response = await send({ kind: 'conversation-seen', conversation: id }, 'f1');

    should(response.status).equal(202);
    should(conversations).eql([['f1', id]]);
    should(reports).eql([]);
    await send({ kind: 'turn-done' }, 'f1');
    should(windows).eql([true, false]);
  });

  it('should refuse a conversation that is not an id, one without its kind and a kind that carries none', async () => {
    const { reports, conversations, send } = world();

    for (const body of [
      { kind: 'conversation-seen' },
      { kind: 'conversation-seen', conversation: '../escape' },
      { kind: 'conversation-seen', conversation: 'a b' },
      { kind: 'conversation-seen', conversation: 'x'.repeat(129) },
      { kind: 'turn-done', conversation: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f' },
      { kind: 'conversation-seen', conversation: 'abc', prompt: 'what the person typed' },
    ])
      should(await refusalOf(send(body, 'f1'))).eql({ status: 400, code: 'invalid_request' });
    should(conversations).eql([]);
    should(reports).eql([]);
  });

  it('should refuse a conversation report that no ferret made, and one over its own window', async () => {
    const { conversations, send } = world({ admit: conversationReport => !conversationReport });

    should(await refusalOf(send({ kind: 'conversation-seen', conversation: 'abc' }))).eql({
      status: 403,
      code: 'not_a_ferret',
    });
    should(await refusalOf(send({ kind: 'conversation-seen', conversation: 'abc' }, 'f1'))).eql({
      status: 429,
      code: 'hook_rate_limited',
    });
    should((await send({ kind: 'turn-done' }, 'f1')).status).equal(202);
    should(conversations).eql([]);
  });
});
