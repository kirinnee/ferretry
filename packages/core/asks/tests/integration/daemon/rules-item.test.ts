import { describe, it } from 'bun:test';
import should from 'should';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { asksHalf } from '../../support/daemon/asks-half.ts';
import type { AskFull, AskId, Page, AskRow } from '../../../contract/v2/index.ts';

const ME = 'f-me' as FerretId;
const OTHER = 'f-other' as FerretId;
const POST = 'POST /v1/ferrets/:ferretId/agenda-rules';
const GET = 'GET /v1/ferrets/:ferretId/agenda-rules';

describe('the real rules wiring and its chosen item', () => {
  it('should link only its own open item, suppress duplicate notices, settle quietly, and keep other rules private', async () => {
    const half = await asksHalf();
    try {
      const asks = half.asksV2For('agenda');
      const mine = ferretStanding(ME);
      const owner = ownerStanding('cli');
      const params = { ferretId: ME };
      const act = (body: unknown, standing = mine) => half.call(POST, params, body, standing);
      const raise = async (ferret: FerretId, title: string): Promise<AskId> => {
        const result = await asks.raise(
          {
            kind: 'notice',
            title,
            why: 'Review the rules below.',
            from: ferret,
            raisedBy: 'agent',
            about: { kind: 'ferret', ref: ferret },
          },
          { by: ferret, requestId: title.replaceAll(' ', '-') },
        );
        return result;
      };
      const chosen = await raise(ME, 'Rules to review');
      const theirs = await raise(OTHER, 'Other rules');
      await act({ action: 'add', words: 'use plain words' });
      const notices = async (): Promise<Page<AskRow>> =>
        await half.asksV2For('asks').find({
          state: ['open'],
          keyPrefix: `rule-notice:${ME}:` as never,
        });
      should((await notices()).rows).have.length(1);
      should((await act({ action: 'on', item: chosen }, owner)).status).equal(403);
      should((await act({ action: 'on', item: theirs })).status).equal(403);
      should((await half.call(POST, params, { action: 'on', item: chosen }, ferretStanding(OTHER))).status).equal(403);
      const linked = await act({ action: 'on', item: chosen });
      should(linked.status).equal(200);
      should(linked.json<{ agendaItem: string }>().agendaItem).equal(chosen);
      should((await notices()).rows).have.length(0);
      await act({ action: 'add', words: 'use metric units' });
      should((await notices()).rows).have.length(0);
      // The yes takes only what the owner saw, even though a second rule arrived meanwhile.
      await act({ action: 'approve', ids: ['R1'] }, owner);
      should((await asks.show(chosen))?.state).equal('open');
      const read = (await half.call(GET, params)).json<{ inForce: { id: string }[]; waiting: { id: string }[] }>();
      should(read.inForce.map(rule => rule.id)).deepEqual(['R1']);
      should(read.waiting.map(rule => rule.id)).deepEqual(['R2']);
      await act({ action: 'drop', id: 'R2' }, owner);
      const ended: AskFull | undefined = await asks.show(chosen);
      should(ended?.state).equal('dismissed');
      should(ended?.closeReason).equal('approved');
      should((await half.call(GET, params)).json()).not.have.property('agendaItem');
      should((await act({ action: 'on', item: chosen })).status).equal(403);
      await act({ action: 'add', words: 'keep the notes short' });
      should((await notices()).rows).have.length(1);
      should((await half.call(GET, params, undefined, ferretStanding(OTHER))).status).equal(403);
    } finally {
      await half.close();
    }
  });
});
