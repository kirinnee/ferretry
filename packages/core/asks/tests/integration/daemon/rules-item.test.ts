import { describe, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import should from 'should';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { asksHalf } from '../../support/daemon/asks-half.ts';
import type { AskId, Page, AskRow, AgendaRead } from '../../../contract/v2/index.ts';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const ME = 'f-me' as FerretId;
const OTHER = 'f-other' as FerretId;
const POST = 'POST /v1/ferrets/:ferretId/agenda-rules';
const GET = 'GET /v1/ferrets/:ferretId/agenda-rules';
const item = (title: string, type = 'got-it') =>
  itemFile({
    type,
    title,
    about: type === 'choice' ? 'Old backup copies can be removed.' : 'Standing rules to review.',
    context:
      type === 'choice'
        ? 'The archive holds backup copies from the previous computer.'
        : 'The assistant wrote down standing rules for you to review.',
    where:
      type === 'choice'
        ? 'A verified backup already exists on the new computer.'
        : 'Each rule waits for your decision in the boxes below.',
    need: type === 'choice' ? 'Choose whether to keep or delete the old copies.' : 'Review each rule below.',
    tabs: 'not-needed',
    after: 'The rules you approve hold from then on.',
    ...(type === 'choice'
      ? {
          options: [
            { label: 'Keep', detail: 'Keep the old files.' },
            { label: 'Delete', detail: 'Delete the old files.' },
          ],
          recommended: 'Keep',
          why: 'The files may still be needed.',
        }
      : {}),
  });

/** Exercise the CLI half used by `fy agenda add --file -`, through the real daemon routes. */
const addThroughCli = async (
  half: Awaited<ReturnType<typeof asksHalf>>,
  ferret: FerretId,
  document: unknown,
): Promise<AskId> => {
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      const input = init as
        | { params?: Record<string, string>; body?: unknown; query?: Record<string, string> }
        | undefined;
      const answer = await half.call(
        route,
        input?.params ?? {},
        input?.body,
        ferretStanding(ferret),
        undefined,
        input?.query,
      );
      if (answer.status >= 400) throw new Error(answer.body);
      return answer.json() as never;
    },
    subscribe: () => () => undefined,
  };
  const command = cli.build?.({
    manifest,
    client,
    env: { FY_SESSION_ID: ferret },
    io: { out: text => out.push(text), err: text => err.push(text), isTty: false },
    readText: async () => JSON.stringify(document),
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-10-01T00:00:00Z') },
  });
  if (command === undefined) throw new Error('CLI half is absent');
  const add = command.verbs['agenda add'] as (invocation: VerbInvocation) => Promise<number>;
  should(await add({ args: [], options: { file: '-', json: true } })).equal(0, err.join('\n'));
  return (JSON.parse(out.join('')) as { id: AskId }).id;
};

describe('the real rules wiring and its chosen item', () => {
  it('should keep rules waiting after Got it and queue the existing acknowledgement for the ferret', async () => {
    const half = await asksHalf();
    try {
      const mine = ferretStanding(ME);
      const params = { ferretId: ME };
      const chosen = await addThroughCli(half, ME, item('Rules awaiting approval'));
      await half.call(POST, params, { action: 'add', words: 'use plain words' }, mine);
      const linked = await half.call(POST, params, { action: 'on', item: chosen }, mine);
      should(linked.status).equal(200, linked.body);
      const shown = await half.asksV2For('agenda').show(chosen);
      should([shown?.waiting, shown?.gotIt]).deepEqual(['owner', 'first']);
      const read = (await half.call('GET /v1/agendas/:id', { id: chosen }, undefined, mine)).json<AgendaRead>();
      const acknowledged = await half.call(
        'POST /v1/agendas/:id/answer',
        { id: chosen },
        { etag: read.etag, reply: { type: 'got-it' } },
        ownerStanding('cli'),
      );
      should(acknowledged.status).equal(200, acknowledged.body);
      should((await half.asksV2For('agenda').show(chosen))?.state).equal('answered');
      const rules = (await half.call(GET, params)).json<{
        waiting: { id: string }[];
        inForce: unknown[];
        agendaItem?: string;
      }>();
      should(rules.waiting.map(rule => rule.id)).deepEqual(['R1']);
      should(rules.inForce).deepEqual([]);
      should(rules.agendaItem).equal(undefined);
      // No delivery provider in this rig: the real acknowledgement waits in the outbox the ferret's terminal drains.
      await half.stop();
      const db = new Database(half.databasePath(), { readonly: true });
      try {
        const rows = db.query('SELECT payload FROM outbox').all() as { payload: string }[];
        const replies = rows
          .map(row => JSON.parse(row.payload) as { ferret?: string; text?: string })
          .filter(row => row.ferret === ME);
        should(replies).have.length(1);
        should(replies[0]?.text).containEql(`The owner answered ^${chosen} (Rules awaiting approval): done`);
      } finally {
        db.close();
      }
    } finally {
      await half.close();
    }
  });

  it('should add through fy agenda add, link only an informational own item, suppress duplicates, and close on the owner’s yes', async () => {
    const half = await asksHalf();
    try {
      const asks = half.asksV2For('agenda');
      const mine = ferretStanding(ME);
      const owner = ownerStanding('cli');
      const params = { ferretId: ME };
      const act = (body: unknown, standing = mine) => half.call(POST, params, body, standing);
      const chosen = await addThroughCli(half, ME, item('Rules to review'));
      const theirs = await addThroughCli(half, OTHER, item('Other rules'));
      const question = await addThroughCli(half, ME, item('Old files', 'choice'));
      const raised = await asks.show(chosen);
      should([raised?.type, raised?.raisedBy, raised?.raiser, raised?.from]).deepEqual(['agenda', 'agent', ME, ME]);
      should((await act({ action: 'on', item: chosen })).status).equal(409);
      should((await asks.show(chosen))?.state).equal('open');
      await act({ action: 'add', words: 'use plain words' });
      const notices = async (): Promise<Page<AskRow>> =>
        await half.asksV2For('asks').find({ state: ['open'], keyPrefix: `rule-notice:${ME}:` as never });
      should((await notices()).rows).have.length(1);
      should((await act({ action: 'on', item: chosen }, owner)).status).equal(403);
      should((await act({ action: 'on', item: theirs })).status).equal(403);
      const refused = await act({ action: 'on', item: question });
      should(refused.status).equal(403);
      should(refused.body).containEql('got-it item');
      should((await half.call(POST, params, { action: 'on', item: chosen }, ferretStanding(OTHER))).status).equal(403);
      const linked = await act({ action: 'on', item: chosen });
      should(linked.status).equal(200, linked.body);
      should(linked.json<{ agendaItem: string }>().agendaItem).equal(chosen);
      should((await notices()).rows).have.length(0);
      await act({ action: 'add', words: 'use metric units' });
      should((await notices()).rows).have.length(0);
      // Only what was shown is approved: the second rule still waits.
      await act({ action: 'approve', ids: ['R1'] }, owner);
      should((await asks.show(chosen))?.state).equal('open');
      const read = (await half.call(GET, params)).json<{ inForce: { id: string }[]; waiting: { id: string }[] }>();
      should(read.inForce.map(rule => rule.id)).deepEqual(['R1']);
      should(read.waiting.map(rule => rule.id)).deepEqual(['R2']);
      await act({ action: 'approve', ids: ['R2'] }, owner);
      const ended = await asks.show(chosen);
      should(ended?.state).equal('dismissed');
      should(ended?.closeReason).equal('approved');
      should((await asks.show(question))?.state).equal('open');
      should((await half.call(GET, params)).json()).not.have.property('agendaItem');
      should((await act({ action: 'on', item: chosen })).status).equal(403);
      await act({ action: 'add', words: 'keep the notes short' });
      should((await notices()).rows).have.length(1);
      should((await half.call(GET, params, undefined, ferretStanding(OTHER))).status).equal(403);
    } finally {
      await half.close();
    }
  });

  it('should clear the link and leave a newly added question open when its last rule is approved', async () => {
    const half = await asksHalf();
    try {
      const mine = ferretStanding(ME);
      const params = { ferretId: ME };
      const chosen = await addThroughCli(half, ME, item('Review standing rules'));
      await half.call(POST, params, { action: 'add', words: 'use plain words' }, mine);
      const linked = await half.call(POST, params, { action: 'on', item: chosen }, mine);
      should(linked.status).equal(200, linked.body);
      const read = (await half.call('GET /v1/agendas/:id', { id: chosen }, undefined, mine)).json<AgendaRead>();
      const changed = await half.call(
        'PUT /v1/agendas/:id',
        { id: chosen },
        { etag: read.etag, item: item('Keep the old backups', 'choice') },
        mine,
      );
      should(changed.status).be.below(300, changed.body);
      should((await half.call(POST, params, { action: 'approve', ids: ['R1'] }, ownerStanding('cli'))).status).equal(
        200,
      );
      should((await half.asksV2For('agenda').show(chosen))?.state).equal('open');
      should((await half.call(GET, params)).json()).not.have.property('agendaItem');
    } finally {
      await half.close();
    }
  });

  it('should give the open item back for the very same words, and a new one once its rules are approved', async () => {
    const half = await asksHalf();
    try {
      const mine = ferretStanding(ME);
      const params = { ferretId: ME };
      const act = (body: unknown, standing = mine) => half.call(POST, params, body, standing);
      const first = await addThroughCli(half, ME, item('Rules to review'));
      await act({ action: 'add', words: 'use plain words' });
      should((await act({ action: 'on', item: first })).status).equal(200);

      // Still open: the same file again names the item the rules stand on, and they stay there.
      const again = await addThroughCli(half, ME, item('Rules to review'));
      should(again).equal(first);
      const still = await act({ action: 'on', item: again });
      should(still.status).equal(200, still.body);
      should(still.json<{ agendaItem: string }>().agendaItem).equal(first);

      await act({ action: 'approve', ids: ['R1'] }, ownerStanding('cli'));
      should((await half.asksV2For('agenda').show(first))?.closeReason).equal('approved');

      // An item that only tells was never a question: the same words are not refused as answered, and the next rules get an item of their own.
      const second = await addThroughCli(half, ME, item('Rules to review'));
      should(second).not.equal(first);
      await act({ action: 'add', words: 'use metric units' });
      const linked = await act({ action: 'on', item: second });
      should(linked.status).equal(200, linked.body);
      should(linked.json<{ agendaItem: string }>().agendaItem).equal(second);
      should((await half.asksV2For('agenda').show(second))?.state).equal('open');
      const read = (await half.call(GET, params)).json<{ inForce: { id: string }[]; waiting: { id: string }[] }>();
      should([read.inForce, read.waiting].map(rules => rules.map(rule => rule.id))).deepEqual([['R1'], ['R2']]);
    } finally {
      await half.close();
    }
  });
});
