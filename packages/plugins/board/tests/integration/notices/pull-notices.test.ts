/** The notices about pull requests over the real send path of the Board, the ferrets' own records and the state folder. */
import { describe, expect, it } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { PullNoticesFile } from '../../../contract/index.ts';
import { ConversationMessages } from '../../../daemon/adapters/messages.ts';
import { PullNoticesStore } from '../../../daemon/adapters/store/pull-notices.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { fateOfRow, noticesWiring } from '../../../daemon/notices-wiring.ts';
import manifest from '../../../manifest.ts';
import { boardTask } from '../../support/board.ts';
import { look, seen, START } from '../../support/notices-world.ts';
import { as, boot } from '../daemon/harness.ts';

const FILE = manifest.data.state.find(each => each.name === 'pull-notices') as unknown as StateFileDef<
  string,
  PullNoticesFile
>;
const LEAD = ferretId('f1');
const BOSS = ferretId('f2');

const world = (folder = new MemoryStateFolder()) => {
  const said: string[] = [];
  const time = { ms: START };
  let minted = 0;
  const conversation = fakeConversation();
  const ferrets = new FakeFerrets();
  ferrets.add({ id: BOSS });
  ferrets.add({ id: LEAD, parent: BOSS });
  const helpers = { leadOf: async () => undefined, addressOf: async (ferret: string) => ferret };
  const diagnostics = { warn: (message: string) => void said.push(message) };
  const notices = noticesWiring({
    kernel: {
      state: folder.port([FILE as never]),
      clock: { now: () => new Date(time.ms).toISOString(), nowMs: () => time.ms },
      ids: { mint: (prefix: string) => `${prefix}-${String((minted += 1))}` },
    } as never,
    file: FILE,
    ferrets,
    parents: { parentOf: async ferret => (ferret === LEAD ? BOSS : undefined) },
    helpers,
    store: { many: async ids => ids.map(id => boardTask({ id, owner: LEAD })) },
    serial: new KeyedSerial(),
    messages: new ConversationMessages(() => conversation, ferrets, helpers, diagnostics),
    conversation: () => conversation,
    diagnostics,
  });
  const pass = async (minutes: number): Promise<void> => {
    time.ms += minutes * 60_000;
    await notices.beat();
  };
  const sent = async (ferret: typeof LEAD) => (await conversation.sends(ferret)).sends.map(each => each.message);
  return { folder, said, conversation, ferrets, notices, pass, sent };
};

describe('a pull request that waits for its lead', () => {
  it('should be one message of the Board, and the same one after a restart', async () => {
    const first = world();
    await first.notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await first.pass(2);
    await first.pass(1);
    expect(await first.sent(LEAD)).toHaveLength(1);
    expect((await first.sent(LEAD))[0]).toContain('fy notice take 1');
    const again = world(first.folder);
    expect(await again.notices.held()).toEqual(await first.notices.held());
  });

  it('should go to the lead above once the lead has said done', async () => {
    const { ferrets, notices, pass, sent } = world();
    ferrets.add({
      id: LEAD,
      parent: BOSS,
      state: 'stopped',
      cause: { kind: 'completed', at: new Date(START).toISOString() } as never,
    });
    await notices.reconcile([look({ task: 'F1' }, [seen('merged')])]);
    await pass(2);
    expect(await sent(LEAD)).toEqual([]);
    expect(await sent(BOSS)).toHaveLength(1);
  });
});

describe('the file of the notices', () => {
  it('should still tell when it is damaged, with numbers nobody has seen, and leave the damaged one alone', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(FILE as never, '{ not json');
    const { notices, pass, sent, said } = world(folder);
    await notices.reconcile([look({ task: 'F1' }, [seen('red')])]);
    await pass(2);
    await pass(2);
    expect(await sent(LEAD)).toHaveLength(1);
    expect((await sent(LEAD))[0]).toMatch(/fy notice take [1-9]\d{5}`/u);
    expect(folder.raw(FILE as never)).toBe('{ not json');
    expect(said.filter(each => each.includes('held in memory'))).toHaveLength(1);
  });

  it('should be read once', async () => {
    const folder = new MemoryStateFolder();
    const store = new PullNoticesStore(folder.port([FILE as never]), FILE, () => START, { warn: () => undefined });
    expect(await store.read()).toBe(await store.read());
  });
});

describe('what became of a message', () => {
  it.each([
    [{ fate: 'delivered', acceptedAt: 'a', fateAt: 'b' }, { kind: 'in', at: 'b' }],
    [{ fate: 'delivered', acceptedAt: 'a' }, { kind: 'in', at: 'a' }],
    [{ fate: 'accepted' }, { kind: 'waiting' }],
    [{ fate: 'queued' }, { kind: 'waiting' }],
    [{ fate: 'queued', withdrawn: true }, { kind: 'lost' }],
    [{ fate: 'cancelled' }, { kind: 'lost' }],
    [{ fate: 'timed_out' }, { kind: 'lost' }],
    [{ fate: 'unaccounted' }, { kind: 'lost' }],
    [undefined, { kind: 'absent' }],
  ])('should read %p as %p', (row, fate) => {
    expect(fateOfRow(row as never)).toEqual(fate as never);
  });
});

describe('fy notice, over the routes', () => {
  it('should answer a ferret and a person, and refuse a wait without a reason', async () => {
    const { host } = await boot();
    const list = await host.request('GET', '/v1/board/notices', { headers: as('ferret:f1') });
    expect([list.status, list.json<{ notices: unknown }>().notices]).toEqual([200, []]);
    const take = async (body: unknown) =>
      await host.request('POST', '/v1/board/notices/take', { headers: as('owner'), body });
    expect((await take({ notices: [4] })).json<unknown>()).toEqual({ taken: [], over: [], unknown: [4] });
    expect((await take({ notices: [4], waitMinutes: 30 })).status).toBe(400);
    expect((await take({ notices: [] })).status).toBe(400);
    await host.stop();
  });
});
