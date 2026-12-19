import { describe, it } from 'bun:test';
import should from 'should';
import { type FerretId, type FerretSignalKind } from '../../../../../contract/index.ts';
import { hookSignalRoutes } from '../../../../../daemon/lib/runtime/mounts/hook-signal.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';

const REPORT = 'POST /v1/ferrets/hook-event';
const own = (name: string) => name as FerretId;

/** The mount over a world of known ferrets, recording every report that reached the hook. */
function world(options: { readonly known?: readonly string[]; readonly admit?: () => boolean } = {}) {
  const reports: Array<readonly [string, FerretSignalKind]> = [];
  const routes = hookSignalRoutes({
    // The credential decides: a call carries the ferret it was made by in `x-caller`, and a person carries none.
    ferretOf: call => {
      const caller = call.request.headers.get('x-caller');
      return typeof caller === 'string' ? own(caller) : undefined;
    },
    knows: ferret => (options.known ?? ['f1', 'f2']).includes(ferret),
    admit: options.admit ?? (() => true),
    report: (ferret, kind) => reports.push([ferret, kind]),
  });
  const send = (body: unknown, caller?: string) =>
    routes[REPORT](
      requestOf({ method: 'POST', body, ...(caller === undefined ? {} : { headers: { 'x-caller': caller } }) }),
    );
  return { reports, send };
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
});
