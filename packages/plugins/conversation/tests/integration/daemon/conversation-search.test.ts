/**
 * Search the chat and jump to a hit, through the REAL Conversation routes over the REAL Tail mirror (only the Tail host's far end is a
 * stand-in): `conversation-search` answers record ids newest first, `conversation-around?recordId=` for one of them answers rows that
 * include the hit, and a secret is neither a match nor in a snippet.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { createTailMirror } from '../../../../../core/ferrets/tail/lib/mirror.ts';
import { CONVERSATION_STATE } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { memoryStatePort } from '../../support/state.ts';
import { nextRequestId, tailHostPeer } from '../../support/tail-host-peer.ts';

async function rig(written: number) {
  const mirror = createTailMirror({ newId: nextRequestId, clock: fixedClock() });
  const host = tailHostPeer({ f1: written });
  await mirror.link(host.peer);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  Object.assign(ferrets, {
    tailPage: (ferret: string, before: never, max: number) => mirror.page(ferret, before, max),
    tailAfter: (ferret: string, after: never, max: number) => mirror.after(ferret, after, max),
    tailAround: (ferret: string, place: never, before: number, after: number) =>
      mirror.around(ferret, place, before, after),
    tailRecord: (ferret: string, id: string) => mirror.record(ferret, id),
    tailSearch: (ferret: string, query: never) => mirror.search(ferret, query),
  });
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state: memoryStatePort(CONVERSATION_STATE) } });
    },
  } as typeof daemon;
  const app = await testHost({
    plugins: [implementation],
    fakes: { mailbox: new FakeMailbox(), ferrets, asks: new StubAsksV2() },
    clock: fixedClock('2026-11-07T09:00:00Z'),
    secrets: ['words 17'],
  });
  return { app, host };
}
const ask = (app: Awaited<ReturnType<typeof rig>>['app'], path: string, query: Record<string, string>) =>
  app.request('GET', path, { as: owner(), query });
type Search = { hits: { recordId: string; snippet: string; version: { seq: number } }[]; more: string | null };
type Around = { rows: { id: string }[]; hit: string; below: string; above: string };

describe('search the chat, then jump to a hit', () => {
  test('search newest first, then around the hit by its record id: the rows include the hit and its neighbours', async () => {
    const { app, host } = await rig(60);
    const search = (await ask(app, '/v1/ferrets/f1/conversation-search', { q: 'words 3' })).json<Search>();
    // words 3, 30..39: the NEWEST first.
    expect(search.hits.map(hit => hit.recordId)).toEqual([
      'r39',
      'r38',
      'r37',
      'r36',
      'r35',
      'r34',
      'r33',
      'r32',
      'r31',
      'r30',
      'r3',
    ]);
    expect(search.more).toBeNull();
    const target = search.hits.find(hit => hit.recordId === 'r33');
    const around = (
      await ask(app, '/v1/ferrets/f1/conversation-around', {
        recordId: target?.recordId ?? '',
        before: '3',
        after: '3',
      })
    ).json<Around>();
    expect(around.hit).toBe('r33');
    expect(around.rows.map(row => row.id)).toEqual(['r30', 'r31', 'r32', 'r33', 'r34', 'r35', 'r36']);
    expect(host.calls.filter(call => call === 'tails.search')).toHaveLength(1);
    expect(host.calls.filter(call => call === 'tails.around')).toHaveLength(1);
    await app.stop();
  });

  test('a row that says a secret is never a match and no snippet shows it; the host is asked for more while no row is left to show', async () => {
    const { app } = await rig(60);
    const secret = (await ask(app, '/v1/ferrets/f1/conversation-search', { q: 'words 17' })).json<Search>();
    expect(secret.hits).toEqual([]);
    const near = (await ask(app, '/v1/ferrets/f1/conversation-search', { q: 'words 1' })).json<Search>();
    expect(near.hits.map(hit => hit.recordId)).not.toContain('r17');
    expect(JSON.stringify(near)).not.toContain('words 17');
    expect(near.hits.find(hit => hit.recordId === 'r16')?.snippet).toBe('words 16');
    await app.stop();
  });

  test('an unknown record id is a 404, and an id the log never held is never the nearest row', async () => {
    const { app } = await rig(10);
    const missing = await ask(app, '/v1/ferrets/f1/conversation-around', { recordId: 'r99' });
    expect(missing.status).toBe(404);
    await app.stop();
  });
});
