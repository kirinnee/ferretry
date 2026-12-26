import { describe, it } from 'bun:test';
import should from 'should';
import type { BackgroundReport, FerretId, FerretSignalKind } from '../../../../../contract/index.ts';
import { hookSignalRoutes } from '../../../../../daemon/lib/runtime/mounts/hook-signal.ts';
import { refusalOf } from '../../support/calls.ts';
import { requestOf } from '../../support/requests.ts';

const REPORT = 'POST /v1/ferrets/hook-event';

function world() {
  const reports: Array<readonly [string, FerretSignalKind, BackgroundReport | undefined]> = [];
  const began: string[] = [];
  const routes = hookSignalRoutes({
    ferretOf: () => 'f1' as FerretId,
    knows: () => true,
    admit: () => true,
    report: (ferret, kind, background) => reports.push([ferret, kind, background]),
    began: ferret => began.push(ferret),
    conversation: () => undefined,
  });
  const send = (body: unknown) => routes[REPORT](requestOf({ method: 'POST', body }));
  return { reports, began, send };
}

describe('the background word of a turn-done report', () => {
  it('should reach the report with the kind, and only on a turn-done', async () => {
    const { reports, send } = world();
    await send({ kind: 'turn-done', background: 'none' });
    await send({ kind: 'turn-done', background: 'some' });
    await send({ kind: 'turn-done' });
    should(reports).eql([
      ['f1', 'turn-done', 'none'],
      ['f1', 'turn-done', 'some'],
      ['f1', 'turn-done', undefined],
    ]);
  });

  it('should refuse the word on any other report, and any word but none and some', async () => {
    const { reports, send } = world();
    should(await refusalOf(send({ kind: 'waiting-idle', background: 'none' }))).eql({
      status: 400,
      code: 'invalid_request',
    });
    should(await refusalOf(send({ kind: 'turn-done', background: 'maybe' }))).eql({
      status: 400,
      code: 'invalid_request',
    });
    should(await refusalOf(send({ kind: 'turn-done', background: 'rm -rf /' }))).eql({
      status: 400,
      code: 'invalid_request',
    });
    should(reports).eql([]);
  });

  it('should take a conversation report as the sign that a turn began', async () => {
    const { began, reports, send } = world();
    await send({ kind: 'conversation-seen', conversation: 'c1' });
    should(began).eql(['f1']);
    should(reports).eql([]);
  });
});
