import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { AsksPortV2 } from '../../../../asks/contract/v2/index.ts';
import { DAEMON_ORIGIN, FerretsPort, Harnesses, Runners, StartDecide } from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * R-0333 M3 + R-0334 V-0032 through the daemon, with NOTHING of the path substituted: the REAL Asks (asks.sqlite on its own
 * worker, A1b-1), Ferrets, Conversation and Board halves, as the generated registry builds them. An answer is one outbox
 * effect that the `asks-drain` job types into the ferret through Conversation, once, under the effect id.
 *
 * Not carried over from v4 (the features are gone with the v4 engine): the card gate that refuses a second card-linked ask,
 * the to-test offer-close, the held-answer batches and "send now", and the structured-question hand-back. The retry
 * after Conversation starts is the drainer's own unit test (`packages/core/asks/tests/unit/daemon/store/drainer.test.ts`). Only the edges are faked: the harness, the
 * runner (the terminal an answer is typed into), the Packs start admission, and the transcript a receipt is proved from.
 * Lineage is Ferrets', focus and gates are Board's, delivery is Conversation's; no test double stands in for any.
 *
 * Fixture values only; no network, no real state.
 */
const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const ASK = {
  action: 'add',
  title: 'Release unblock',
  subject: 'Ship it?',
  why: 'The release is ready.',
  premise: 'A ferret needs the owner.',
  context: 'The work waits on this answer.',
  howToResolve: 'Answer yes or no.',
  ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
};
/** What the ferret is told: who acted, the ask (its reference and its question) and the choice. */
const TOLD = 'The owner answered ^A1 (Release unblock): chose';

type Entry = { id: string; role: string; text: string; at: string };

const world = async (options: { readonly conversation?: boolean } = {}) => {
  const runner = new FakeRunner();
  const harness = new FakeHarness();
  const transcript: Entry[] = [];
  harness.transcript.read = async () => transcript as never;
  let standing = ownerStanding();
  const stub = (id: string, hooks: Record<string, unknown>, declared: Parameters<typeof definePlugin>[0]['hooks']) =>
    implementDaemon(
      definePlugin({
        id,
        title: `${id} (stand-in)`,
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: declared,
      }),
      { build: () => ({ hooks: hooks as never }) },
    );
  const h = await testHost({
    everyDirectory: true,
    plugins: [
      real('asks'),
      real('ferrets'),
      real('mailbox'),
      ...(options.conversation === false ? [] : [real('conversation')]),
      real('board'),
      stub('packs', { 'start.decide': () => ({ allow: true }) }, { takes: [{ hook: StartDecide }] }),
      stub('claude-code', { 'harnesses:claude-code': harness }, { takes: [{ hook: Harnesses, key: 'claude-code' }] }),
      stub('terminals', { 'runners:tmux': runner }, { takes: [{ hook: Runners, key: 'tmux' }] }),
    ],
    gate: new StandInAdmission(() => standing),
    fakes: { gate: new FakeGate(), vault: new FakeVault() },
  });
  const start = async (body: Record<string, unknown>) => {
    const started = await h.request('POST', '/v1/ferrets', { headers: { 'x-fy-request-id': randomUUID() }, body });
    expect(started.status).toBeLessThan(300);
    const { id } = started.json<{ id: string }>();
    await h.settle();
    // `fy send` reaches a ferret by its callsign (the registry's name), else its id: read it from the daemon.
    const listed = (await h.request('GET', `/v1/ferrets/${id}`)).json<{ name?: string }>();
    return { id, address: listed.name ?? id };
  };
  return {
    h,
    runner,
    transcript,
    start,
    as: (who: 'owner' | string) => {
      standing = who === 'owner' ? ownerStanding() : ferretStanding(who as never);
    },
  };
};

const worlds: Awaited<ReturnType<typeof world>>[] = [];
afterEach(async () => {
  await Promise.all(worlds.splice(0).map(async w => await w.h.stop()));
});
const open = async (options: { readonly conversation?: boolean } = {}) => {
  const w = await world(options);
  worlds.push(w);
  return w;
};

describe('R-0333 M3: lineage, focus and home through the real Ferrets and Board', () => {
  test('a sub-ferret’s add is a 403 naming its lead’s callsign, creates no item, and reaches the lead once as its own message', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    const child = await w.start({ folder: '/work/lead', parent: lead.id, prompt: 'Help the lead.' });

    w.as(child.id);
    const refused = await w.h.request('POST', `/v1/ferrets/${child.id}/agenda`, {
      body: ASK,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });

    expect(refused.status).toBe(403);
    expect(refused.body).toContain('You are a sub-ferret');
    expect(refused.body).toContain(`hands your words on to your lead ${lead.address}`);
    // Tried again under another id, and a notice: the lead reads the first once, and the notice.
    for (const body of [ASK, { ...ASK, notice: true, subject: 'The pond leaks', title: undefined, ask: undefined }])
      await w.h.request('POST', `/v1/ferrets/${child.id}/agenda`, {
        body,
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      });
    w.as('owner');
    // What waits for the lead, or was typed: words of several lines reach the pane as a file to read, so the mailbox is read, not the pane.
    const read = async () => {
      const at = `/v1/ferrets/${lead.id}`;
      const { messages } = (await w.h.request('GET', `${at}/queue`)).json<{
        messages: { text: string; sender: string; from?: string; by?: { kind: string } }[];
      }>();
      return messages.filter(message => message.text.includes('before the owner'));
    };
    let handed = await read();
    for (let i = 0; i < 100 && !handed.some(message => message.text.includes('The pond leaks')); i += 1) {
      await w.h.runJob('asks-drain');
      await w.h.settle();
      await Bun.sleep(20);
      handed = await read();
    }
    const text = handed.map(message => message.text).join('\n');
    expect(text.split('I tried to put this item before the owner').length - 1).toBe(1);
    expect(text.split('I tried to put this notice before the owner').length - 1).toBe(1);
    // Never the owner's: the mailbox names the sub-ferret as who sent it.
    expect(handed.map(({ sender, from, by }) => [sender, from, by?.kind])).toEqual(
      handed.map(() => ['agent', child.id, 'ferret']),
    );
    expect(text).toContain('Ship it?');
    const listed = await w.h.request('GET', `/v1/ferrets/${child.id}/agenda`);
    expect(listed.json<{ items: unknown[] }>().items).toHaveLength(0);
    expect((await w.h.request('GET', `/v1/ferrets/${lead.id}/agenda`)).json<{ items: unknown[] }>().items).toHaveLength(
      0,
    );
  });

  test('a sub-ferret whose lead has ended is told to say it in its own result, and nothing is typed anywhere', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    const child = await w.start({ folder: '/work/lead', parent: lead.id, prompt: 'Help the lead.' });
    expect((await w.h.request('POST', `/v1/ferrets/${lead.id}/stop`, { body: {} })).status).toBeLessThan(300);
    await w.h.settle();
    w.as(child.id);
    const refused = await w.h.request('POST', `/v1/ferrets/${child.id}/agenda`, {
      body: ASK,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toContain(`your lead ${lead.address} has ended`);
    await w.h.runJob('asks-drain');
    await w.h.settle();
    expect(w.runner.deliveries.filter(({ delivery }) => delivery.text.includes('before the owner'))).toEqual([]);
  });

  test('`auto` alone refuses nobody: the owner’s ferret from the page’s defaults may ask, a job of the daemon may not', async () => {
    const w = await open();
    const own = await w.start({ folder: '/work/lead', prompt: 'Lead the work.', mode: 'auto' });
    const job = await w.h
      .provided(FerretsPort, 'board')
      .start(
        { folder: '/work/lead', prompt: 'Sweep.', by: 'owner', role: 'lead', options: { mode: 'auto' } } as never,
        DAEMON_ORIGIN,
      );
    if (!job.ok) throw new Error('the job did not start');
    await w.h.settle();
    const raise = async (id: string) => {
      w.as(id);
      return await w.h.request('POST', `/v1/ferrets/${id}/agenda`, {
        body: ASK,
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      });
    };
    expect((await raise(own.id)).status).toBe(200);
    const refused = await raise(job.value);
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('You work in the background');
    w.as('owner');
    const open_ = async (id: string) =>
      (await w.h.request('GET', `/v1/ferrets/${id}/agenda`)).json<{ items: { subject: string }[] }>().items;
    expect((await open_(own.id)).map(({ subject }) => subject)).toEqual(['Release unblock']);
    expect(await open_(job.value)).toEqual([]);
  });

  test('a lead’s add is accepted and carries the card Board says it focuses on', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    const task = await w.h.request('POST', '/v1/board/cards', {
      body: {
        kind: 'feature',
        title: 'Ship release',
        assignee: lead.id,
        howToTest: 'Open the release and check its version.',
        ask: { text: 'Ship the release.', source: 'owner' },
      },
    });
    expect(task.status).toBe(200);
    const taskId = task.json<{ task: { id: string } }>().task.id;
    w.as(lead.id);
    expect((await w.h.request('POST', `/v1/board/cards/${taskId}`, { body: { action: 'focus' } })).status).toBe(200);

    const added = await w.h.request('POST', `/v1/ferrets/${lead.id}/agenda`, {
      body: ASK,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });

    expect(added.status).toBe(200);
    expect(added.json<{ items: { task?: { id: string } }[] }>().items[0]?.task?.id).toBe(taskId);
  });

  test('a notice about a sub-ferret stands on that sub-ferret’s board; its lead’s board does not gain it (no home rule in 5.0)', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    const child = await w.start({ folder: '/work/lead', parent: lead.id, prompt: 'Help the lead.' });
    const asks = w.h.provided(AsksPortV2, 'board');

    const id = await asks.notify(
      {
        title: 'Helper has blocked work',
        why: 'It waits on a decision.',
        about: { kind: 'ferret', ref: child.id },
        raisedBy: 'daemon',
      },
      { requestId: 'helper-blocked-1', raiseKey: 'helper-blocked' },
    );
    const again = await asks.notify(
      {
        title: 'Helper has blocked work',
        why: 'It waits on a decision.',
        about: { kind: 'ferret', ref: child.id },
        raisedBy: 'daemon',
      },
      { requestId: 'helper-blocked-1', raiseKey: 'helper-blocked' },
    );

    expect(again).toBe(id);
    const childBoard = (await w.h.request('GET', `/v1/ferrets/${child.id}/agenda`)).json<{
      items: { id: string; subject: string }[];
    }>().items;
    expect(childBoard.map(item => item.subject)).toEqual(['Helper has blocked work']);
    const leadBoard = (await w.h.request('GET', `/v1/ferrets/${lead.id}/agenda`)).json<{ items: unknown[] }>().items;
    expect(leadBoard).toHaveLength(0);
  });
});

describe('R-0334 V-0032: an owner’s answer reaches the ferret through the real Conversation', () => {
  const add = async (w: Awaited<ReturnType<typeof world>>, leadId: string) => {
    w.as(leadId);
    const added = await w.h.request('POST', `/v1/ferrets/${leadId}/agenda`, {
      body: ASK,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
    expect(added.status).toBe(200);
    w.as('owner');
  };
  const answer = async (w: Awaited<ReturnType<typeof world>>, leadId: string, requestId = 'answer-1') =>
    await w.h.request('POST', `/v1/ferrets/${leadId}/agenda`, {
      body: { action: 'resolve', id: 'A1', response: { kind: 'multiple-choice', choice: 'Yes' } },
      headers: { 'x-fy-request-id': requestId },
    });
  /** The drainer runs on real I/O turns the fake clock does not drive: run it until the runner has typed, bounded. */
  const drain = async (w: Awaited<ReturnType<typeof world>>) => {
    for (let i = 0; i < 100; i += 1) {
      await w.h.runJob('asks-drain');
      await w.h.settle();
      if (w.runner.deliveries.some(d => d.delivery.text.includes(TOLD))) return;
      await Bun.sleep(20);
    }
  };
  const typed = (w: Awaited<ReturnType<typeof world>>) =>
    w.runner.deliveries.filter(d => d.delivery.text.includes(TOLD));

  test('is typed into the runner once, as one Mailbox send keyed by the effect id, and a second drain types nothing', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    await add(w, lead.id);

    expect((await answer(w, lead.id)).status).toBe(200);
    await drain(w);

    expect(typed(w)).toHaveLength(1);
    expect(typed(w)[0]?.delivery.text).toContain('Yes');
    const sends = (await w.h.request('GET', `/v1/ferrets/${lead.id}/sends`)).json<{ sends: { sendId: string }[] }>()
      .sends;
    expect(sends).toHaveLength(1);
    // The same effect again (a second drain, and the same answer replayed under its request id) types nothing a second time.
    await w.h.runJob('asks-drain');
    await w.h.settle();
    expect((await answer(w, lead.id)).status).toBe(200);
    await w.h.runJob('asks-drain');
    await w.h.settle();
    expect(typed(w)).toHaveLength(1);
    const board = (await w.h.request('GET', `/v1/ferrets/${lead.id}/agenda`)).json<{
      items: unknown[];
      resolved: { id: string }[];
    }>();
    expect(board.items).toEqual([]);
    expect(board.resolved.map(item => item.id)).toEqual(['A1']);
  });

  test("an answer stands in the ferret's queue at once: nobody runs the drain and no tick comes (the host has no clock of jobs), the answer's own commit wakes it", async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    await add(w, lead.id);

    expect((await answer(w, lead.id)).status).toBe(200);
    // No `runJob('asks-drain')` here: only the wake that the commit of the answer gives. Bounded to a second, far below the 5 s tick.
    const until = Date.now() + 1_000;
    while (typed(w).length === 0 && Date.now() < until) {
      await w.h.settle();
      await Bun.sleep(10);
    }

    expect(typed(w)).toHaveLength(1);
    expect(typed(w)[0]?.delivery.text).toContain('Yes');
    const sends = (await w.h.request('GET', `/v1/ferrets/${lead.id}/sends`)).json<{ sends: { sendId: string }[] }>()
      .sends;
    expect(sends).toHaveLength(1);
  });

  test('with Conversation off the answer is recorded and held: nothing is typed, nothing is lost', async () => {
    const w = await open({ conversation: false });
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    await add(w, lead.id);

    expect((await answer(w, lead.id)).status).toBe(200);
    for (let i = 0; i < 5; i += 1) {
      await w.h.runJob('asks-drain');
      await w.h.settle();
    }

    expect(typed(w)).toHaveLength(0);
    const board = (await w.h.request('GET', `/v1/ferrets/${lead.id}/agenda`)).json<{ resolved: { id: string }[] }>();
    expect(board.resolved.map(item => item.id)).toEqual(['A1']);
  });
});

describe('an owner’s answer with no request id, through the real halves', () => {
  test('is refused at once with the sentence that names the header, and the item stays open', async () => {
    const w = await open();
    const lead = await w.start({ folder: '/work/lead', prompt: 'Lead the work.' });
    w.as(lead.id);
    expect(
      (
        await w.h.request('POST', `/v1/ferrets/${lead.id}/agenda`, {
          body: ASK,
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        })
      ).status,
    ).toBe(200);
    w.as('owner');

    // Answered with the driven clock never moved: nothing on the refusal path waits on time.
    const refused = await w.h.request('POST', `/v1/ferrets/${lead.id}/agenda`, {
      body: { action: 'resolve', id: 'A1', response: { kind: 'multiple-choice', choice: 'Yes' } },
    });

    expect(refused.status).toBe(400);
    expect(refused.body).toContain('missing_request_id');
    expect(refused.body).toContain('this request must carry x-fy-request-id');
    const board = (await w.h.request('GET', `/v1/ferrets/${lead.id}/agenda`)).json<{ items: { id: string }[] }>();
    expect(board.items.map(item => item.id)).toEqual(['A1']);
  });
});
