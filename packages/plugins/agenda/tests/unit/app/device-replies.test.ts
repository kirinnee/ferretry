/**
 * AN ANSWER IN ITS FERRET'S CHAT FROM THE PRESS ON (Agenda's side): the real answers over the real outbox, with a machine a test drives by hand.
 * What the chat would draw is read after EVERY change, so a moment with no row, or with two, is seen.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { agendaAnswerId, answerSendId, deviceGiver, requestAnswerId } from '@ferretry/core-asks/contract/v2';
import type { DeviceReply } from '@ferretry/plugin-conversation/contract';
import {
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  MemoryAgendaOutboxBackend,
} from '../../../app/features/outbox/agenda-outbox.ts';
import { DeviceReplies, LANDS_WITHIN_MS, UNWATCHED_MS } from '../../../app/features/outbox/device-replies.ts';
import { AgendaAnswers } from '../../../app/lib/ask-answers.ts';
import type { AgendaRound } from '../../../app/lib/agenda-round.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { row } from '../../support/app/ask-world.ts';
import { answer, flush, outboxHarness, refusal } from '../../support/app/outbox-harness.ts';

const D = daemonId('daemon-a');
const WREN = 'ferret-1';
const ITEM = row(5, { type: 'agenda', title: 'Which bed first' });
const OPTIONS = [
  { id: 'roses', label: 'Roses' },
  { id: 'ferns', label: 'Ferns' },
];
const ACTION = { type: 'choice', options: OPTIONS, recommended: 'ferns', why: 'Dry.' };
/** The item as it was read when its thread had `rounds` rounds. */
const round = (rounds = 1, version = rounds): AgendaRound =>
  ({
    id: 'A5',
    etag: `A5.v${version}`,
    state: 'open',
    action: ACTION,
    agenda: {
      premise: 'p',
      whereWeAre: 'w',
      links: {},
      rounds: Array.from({ length: rounds }, () => ({ action: ACTION })),
    },
  }) as unknown as AgendaRound;
const FERNS = { type: 'choice', choice: 'ferns', text: 'the front row' } as const;
const SAID = 'The owner answered ^A5 (Which bed first): chose\nFerns (ferns)\nthe front row';
const ID = answerSendId(agendaAnswerId('A5', 0));

interface Held {
  readonly answer: (value: unknown) => void;
  readonly fail: (error: unknown) => void;
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** One page over `backend`: its answers, a machine that answers when told, and a clock moved by hand. */
const page = (backend: AgendaOutboxBackend = new MemoryAgendaOutboxBackend()) => {
  const held: Held[] = [];
  const clock = { now: Date.parse('2026-12-29T20:00:00.000Z') };
  const timers = new Map<object, { readonly run: () => void; readonly at: number }>();
  const time = {
    now: () => clock.now,
    setTimer: (run: () => void, ms: number) => {
      const handle = {};
      timers.set(handle, { run, at: clock.now + ms });
      return handle;
    },
    clearTimer: (handle: unknown) => void timers.delete(handle as object),
  };
  const client = {
    call: () => new Promise<unknown>((resolve, reject) => void held.push({ answer: resolve, fail: reject })),
  };
  const answers = new AgendaAnswers(
    new AskStore(),
    () => client as never,
    () => undefined,
    {
      backend,
      locks: null,
      random: () => 1,
      ...time,
    },
  );
  const hook = answers.replies.hookFor(D);
  /** The rows of the ferret's chat at every change of them, by what a person tells apart. */
  const seen: (readonly DeviceReply[])[] = [];
  const watch = (ferret = WREN) => {
    const stop = hook.subscribe(ferret, () => void seen.push(hook.entries(ferret)));
    stops.push(stop);
    return stop;
  };
  const move = async (ms: number) => {
    clock.now += ms;
    for (const [handle, timer] of [...timers])
      if (timer.at <= clock.now) {
        timers.delete(handle);
        timer.run();
      }
    await flush();
  };
  const now = () => hook.entries(WREN).map(({ id, phase, refused }) => [id, refused ?? phase]);
  /** Every change from the press on (before it, a chat that opens hears of an empty list). */
  const sincePress = () => seen.slice(seen.findIndex(rows => rows.length > 0));
  return { answers, hook, held, seen, sincePress, watch, move, now, backend };
};

const reply = async (
  p: ReturnType<typeof page>,
  read = round(),
  said: Parameters<AgendaAnswers['reply']>[3] = FERNS,
) => {
  const posted = await p.answers.reply(D, ITEM, read, said);
  posted.outcome.catch(() => undefined);
  await flush();
  return posted;
};

describe('an answer of this device in its ferret’s chat', () => {
  test('stands there at the press, before anything is stored or sent, with the id and the words the machine will use', async () => {
    let stored: (() => void) | undefined;
    const slow = new MemoryAgendaOutboxBackend();
    const p = page({
      all: () => slow.all(),
      delete: id => slow.delete(id),
      put: async entry => {
        await new Promise<void>(resolve => {
          stored = resolve;
        });
        await slow.put(entry);
      },
    });
    p.watch();
    await p.answers.start();
    const posting = p.answers.reply(D, ITEM, round(), FERNS);
    await flush();
    expect(p.held).toHaveLength(0);
    expect(p.hook.entries(WREN)).toMatchObject([
      { id: ID, message: expect.stringContaining(SAID), ferretId: WREN, phase: 'sending' },
    ]);
    stored?.();
    (await posting).outcome.catch(() => undefined);
  });

  test('is one row at every change from the press to the machine’s own row, and goes when the chat shows that', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.held[0]?.answer({ answered: true, told: WREN });
    await flush();
    expect(p.now()).toEqual([[ID, 'sent']]);
    // The outbox has nothing any more: the answer is the machine's.
    expect(p.answers.outbox.snapshot()).toEqual([]);
    expect(await p.backend.all()).toEqual([]);
    expect(p.seen.length).toBeGreaterThan(1);
    for (const rows of p.sincePress()) expect(rows.map(each => each.id)).toEqual([ID]);
    p.hook.confirm(
      WREN,
      p.hook.entries(WREN).map(each => each.key),
    );
    expect(p.now()).toEqual([]);
  });

  test('a chat never lets one go that the machine has not answered', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.hook.confirm(
      WREN,
      p.hook.entries(WREN).map(each => each.key),
    );
    expect(p.now()).toEqual([[ID, 'sending']]);
    expect(await p.backend.all()).toHaveLength(1);
  });

  test('says Waiting after a try that could not leave, and while the machine is away; Sending again when it goes', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.held[0]?.fail(refusal(0));
    await flush();
    expect(p.now()).toEqual([[ID, 'waiting']]);
    await p.move(1_000);
    expect(p.now()).toEqual([[ID, 'sending']]);
    p.answers.replies.connected(D, false);
    expect(p.now()).toEqual([[ID, 'waiting']]);
    p.answers.replies.connected(D, true);
    expect(p.now()).toEqual([[ID, 'sending']]);
  });

  test('a reload in the middle keeps it: another page over the same store draws the same row', async () => {
    const first = page();
    await reply(first);
    first.answers.outbox.stop();
    const second = page(first.backend);
    second.watch();
    await second.answers.outbox.load();
    expect(second.hook.entries(WREN)).toMatchObject([{ id: ID, message: expect.stringContaining(SAID) }]);
    void second.answers.outbox.drainAll();
    await flush();
    second.held[0]?.answer({ answered: true, told: WREN });
    await flush();
    expect(second.now()).toEqual([[ID, 'sent']]);
  });

  test('names the round it was READ at, never a newer one', async () => {
    const p = page();
    p.watch();
    await reply(p, round(2, 7));
    expect(p.now()).toEqual([[answerSendId(agendaAnswerId('A5', 1)), 'sending']]);
  });

  test('refused: it says so in the machine’s words until the owner has seen that on the item', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.held[0]?.fail(refusal(409, 'busy', 'The item is being answered.'));
    await flush();
    expect(p.now()).toEqual([[ID, 'The item is being answered.']]);
    for (const rows of p.sincePress()) expect(rows).toHaveLength(1);
    p.answers.seen(D, 'A5');
    expect(p.now()).toEqual([]);
  });

  test('"may have applied" is no refusal: it goes on as Sending and ends by the bound', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.held[0]?.fail(refusal(409, 'outcome_unknown'));
    await flush();
    expect(p.now()).toEqual([[ID, 'sending']]);
    await p.move(LANDS_WITHIN_MS);
    expect(p.now()).toEqual([]);
  });

  test('the machine says the words went to another ferret, or to none: the row goes at once', async () => {
    for (const told of ['ferret-2', null]) {
      const p = page();
      p.watch();
      await reply(p);
      expect(p.now()).toHaveLength(1);
      p.held[0]?.answer({ answered: true, told });
      await flush();
      expect(p.now()).toEqual([]);
    }
  });
});

describe('every row ends', () => {
  const landed = async (answered: unknown = { answered: true }) => {
    const p = page();
    const stop = p.watch();
    await reply(p);
    p.held[0]?.answer(answered);
    await flush();
    expect(p.now()).toEqual([[ID, 'sent']]);
    return { ...p, stop };
  };

  test('after a minute in which nothing of it came, also from an older machine that does not say whom it told', async () => {
    const p = await landed();
    await p.move(LANDS_WITHIN_MS - 1);
    expect(p.now()).toHaveLength(1);
    await p.move(1);
    expect(p.now()).toEqual([]);
  });

  test('the minute stands still while the machine is away, while it holds the words, and while no chat looks', async () => {
    const p = await landed();
    const key = p.hook.entries(WREN)[0]?.key ?? '';
    await p.move(30_000);
    p.answers.replies.connected(D, false);
    await p.move(LANDS_WITHIN_MS * 2);
    p.answers.replies.connected(D, true);
    p.hook.held(WREN, [key]);
    await p.move(LANDS_WITHIN_MS * 2);
    p.hook.held(WREN, []);
    p.stop();
    await p.move(LANDS_WITHIN_MS * 2);
    p.watch();
    expect(p.now()).toHaveLength(1);
    await p.move(29_999);
    expect(p.now()).toHaveLength(1);
    await p.move(1);
    expect(p.now()).toEqual([]);
  });

  test('one no chat looked at for ten minutes is old: drawn where the machine still holds it, and else it ends', async () => {
    const p = await landed();
    p.stop();
    await p.move(UNWATCHED_MS + 1);
    p.watch();
    const [old] = p.hook.entries(WREN);
    expect(old).toMatchObject({ id: ID, phase: 'sent', old: true });
    p.hook.held(WREN, [old?.key ?? '']);
    expect(p.hook.entries(WREN)[0]).toMatchObject({ wasHeld: true });
    expect(p.hook.entries(WREN)[0]?.old).toBeUndefined();
    await p.move(LANDS_WITHIN_MS * 3);
    expect(p.now()).toEqual([[ID, 'sent']]);
    p.hook.held(WREN, []);
    await p.move(LANDS_WITHIN_MS);
    expect(p.now()).toEqual([]);
  });

  test('a reload while the ferret works does not take it out of the chat; when it has ended, a page after that knows nothing of it', async () => {
    const p = await landed();
    p.answers.outbox.stop();
    const next = page(p.backend);
    next.watch();
    await next.answers.start();
    await flush();
    expect(next.now()).toEqual([[ID, 'sent']]);
    // Nothing was sent again for it.
    expect(next.held).toHaveLength(0);
    next.hook.confirm(
      WREN,
      next.hook.entries(WREN).map(each => each.key),
    );
    await flush();
    const last = page(p.backend);
    last.watch();
    await last.answers.start();
    expect(last.now()).toEqual([]);
  });

  test('what a page a day ago left is forgotten', async () => {
    const p = await landed();
    const next = page(p.backend);
    await next.move(86_400_001);
    next.watch();
    await next.answers.start();
    expect(next.now()).toEqual([]);
    await flush();
    expect(await (p.backend as MemoryAgendaOutboxBackend).landed()).toEqual([]);
  });

  test('the kept row holds the message alone and no outbox takes it for an answer, an older one neither', async () => {
    const p = await landed();
    const [row] = await (p.backend as MemoryAgendaOutboxBackend).landed();
    expect(Object.keys(row ?? {}).sort()).toEqual(['createdAt', 'daemonId', 'format', 'id', 'since', 'sure', 'told']);
    // Every app before this one reads the formats 1 and 2 and leaves any other alone.
    expect(row?.format).toBe(3);
    expect(await p.backend.all()).toEqual([]);
  });

  test('unpaired: nothing of that machine is drawn any more', async () => {
    const p = await landed();
    p.answers.replies.forget(D);
    expect(p.now()).toEqual([]);
    await flush();
    expect(await (p.backend as MemoryAgendaOutboxBackend).landed()).toEqual([]);
  });
});

describe('what is no message to a ferret has no row', () => {
  test('a Later, an item of the program, an item that was not read whole, and a route whose id only the machine makes', async () => {
    const p = page();
    p.watch();
    await reply(p, round(), { type: 'later' });
    await p.answers.reply(D, { ...ITEM, raisedBy: 'daemon' }, round(), FERNS);
    await p.answers.reply(D, ITEM, { etag: 'A5.v1' }, FERNS);
    await p.answers.reply(D, ITEM, { etag: 'A5.v1', agenda: {} }, FERNS);
    await p.answers.post(D, ITEM, { route: 'act', body: { action: 'resolve', id: 'A5' } });
    await flush();
    expect(p.answers.outbox.snapshot()).toHaveLength(5);
    expect(p.now()).toEqual([]);
  });

  test('a secret prompt is refused before anything is kept, so no word of it is ever here', async () => {
    const p = page();
    p.watch();
    const secret = row(5, { type: 'input', title: 'A password' });
    const given = p.answers.reply(D, secret, round(), { type: 'words', text: 'not-a-real-one' });
    expect(
      await given.then(
        () => 'kept',
        () => 'refused',
      ),
    ).toBe('refused');
    expect([p.now(), await p.backend.all()]).toEqual([[], []]);
  });

  test('an answer that is held for its Undo is none yet; when its time is over it is one', async () => {
    const p = page();
    p.watch();
    const told = () => ({ id: ID, ferret: WREN, text: SAID });
    const request = { route: 'act', body: { action: 'dismiss', id: 'A5' } } as const;
    await p.answers.post(D, ITEM, request, undefined, 5_000, told);
    await flush();
    expect(p.now()).toEqual([]);
    await p.move(5_000);
    expect(p.now()).toEqual([[ID, 'sending']]);
  });
});

test('one more line follows its answer, each under its own id, in the order they were written', async () => {
  const p = page();
  p.watch();
  await reply(p);
  await p.answers.more(D, ITEM, 'and the gate too');
  await flush();
  const [answered, line] = p.hook.entries(WREN);
  expect([answered?.message, line?.message]).toEqual([expect.stringContaining(SAID), '^A5 and the gate too']);
  // The question and every choice stand under the owner's words, as the machine will say them.
  expect(answered?.message).toContain('The choices: Roses | Ferns (picked)');
  expect(line?.id).toBe(`more:A5/${line?.key}`);
});

test('twenty answers, each to its own item: twenty rows from the presses on, and none is ever missing or doubled on the way', async () => {
  const p = page();
  p.watch();
  const items = Array.from({ length: 20 }, (_, at) => row(at + 1, { type: 'agenda', title: `Bed ${at + 1}` }));
  await Promise.all(items.map(item => p.answers.reply(D, item, { ...round(), etag: `${item.id}.v1` }, FERNS)));
  const ids = items.map(item => answerSendId(agendaAnswerId(item.id, 0))).sort();
  const from = p.seen.length;
  for (let at = 0; at < 20; at += 1) {
    await flush();
    p.held[at]?.answer({ answered: true, told: WREN });
  }
  await flush();
  expect(p.held).toHaveLength(20);
  for (const rows of p.seen.slice(from)) expect(rows.map(each => each.id).sort()).toEqual(ids);
  expect(p.now().every(([, phase]) => phase === 'sent')).toBe(true);
});

describe('what is kept after the machine took it is no answer', () => {
  test('nothing counts it: no answer on its way, none waiting, none refused; and a second tab neither sends it nor loses it', async () => {
    const p = page();
    p.watch();
    await reply(p);
    p.held[0]?.answer({ answered: true, told: WREN });
    await flush();
    const tab = page(p.backend);
    tab.watch();
    await tab.answers.start();
    await tab.answers.outbox.drainAll();
    await flush();
    for (const each of [p, tab]) {
      expect(each.answers.onItsWay(D, 'A5')).toBe(false);
      expect([each.answers.outbox.snapshot(), each.answers.outbox.refusals()]).toEqual([[], []]);
    }
    expect(tab.held).toHaveLength(0);
    expect(tab.now()).toEqual([[ID, 'sent']]);
  });
});

describe('the field in the stored row', () => {
  test('a row of an older page, without it, still goes out; it has no row in the chat', async () => {
    const h = outboxHarness();
    const old = { format: 2, id: 'old-1', daemonId: 'daemon-a', ferretId: WREN, itemId: 'A5', seq: 1 };
    await h.backend.put({
      ...old,
      request: { route: 'round', body: { etag: 'A5.v1', reply: FERNS } },
      createdAt: '2026-12-29T20:00:00.000Z',
    } as AgendaOutboxEntry);
    const replies = new DeviceReplies(h.outbox);
    await h.outbox.start();
    expect(h.tries.map(each => each.id)).toEqual(['old-1']);
    expect(replies.hookFor('daemon-a').entries(WREN)).toEqual([]);
  });

  test('a row with it is, but for that one field, the row an older page knows and sends', async () => {
    const h = outboxHarness();
    h.reachable = false;
    await h.outbox.submit(answer({ told: () => ({ id: ID, ferret: WREN, text: SAID }) }));
    await h.outbox.submit(answer());
    const [withIt, without] = await h.backend.all();
    const { told, ...rest } = withIt as AgendaOutboxEntry;
    expect(told).toEqual({ id: ID, ferret: WREN, text: SAID });
    expect({ ...rest, id: '', seq: 0 }).toEqual({ ...(without as AgendaOutboxEntry), id: '', seq: 0 });
  });
});

test('a drawn list is the same object until something of it changes', async () => {
  const p = page();
  p.watch();
  await reply(p);
  const before = p.hook.entries(WREN);
  await p.answers.reply(D, row(9, { from: 'ferret-2', type: 'agenda' }), round(), FERNS);
  await flush();
  expect(p.hook.entries(WREN)).toBe(before);
  expect(p.hook.entries('nobody')).toBe(p.hook.entries('nobody'));
});

describe('an act that names no round', () => {
  const YES = { action: 'resolve', id: 'A5', response: { kind: 'permission', decision: 'approve' } } as const;
  const OLD = row(5, { type: 'yesno', title: 'Carry on' });

  test('stands in the chat at the press too, under the id the machine makes of this device and the request', async () => {
    const p = page();
    p.watch();
    p.answers.calledAt(D, 'fy_dev_made_up');
    await p.answers.post(D, OLD, { route: 'act', body: YES });
    await flush();
    const [ours] = p.hook.entries(WREN);
    expect(ours?.id).toBe(answerSendId(requestAnswerId(deviceGiver('fy_dev_made_up'), ours?.key ?? '')));
    expect(ours?.message).toStartWith('The owner answered ^A5 (Carry on): ');
  });

  test('paired anew between the press and the send: the machine says the id it sends under, and that is the row’s from then on', async () => {
    const p = page();
    p.watch();
    p.answers.calledAt(D, 'fy_dev_made_up');
    await p.answers.post(D, OLD, { route: 'act', body: YES });
    await flush();
    p.held[0]?.answer({ v: 1, items: [], send: 'deliver:an_other_name' });
    await flush();
    expect(p.now()).toEqual([['deliver:an_other_name', 'sent']]);
    expect(p.hook.entries(WREN)[0]?.byGiver).toBe(true);
  });

  test('a "not needed" has its row when its Undo is over, never before', async () => {
    const p = page();
    p.watch();
    p.answers.calledAt(D, 'fy_dev_made_up');
    await p.answers.post(D, OLD, { route: 'act', body: { action: 'dismiss', id: 'A5' } }, undefined, 9_000);
    await flush();
    expect(p.now()).toEqual([]);
    await p.move(9_000);
    expect(p.now()).toHaveLength(1);
  });

  test('a device that does not know its name there, or whose pairing ended, draws none early: never a row under another id', async () => {
    const p = page();
    p.watch();
    await p.answers.post(D, OLD, { route: 'act', body: YES });
    p.answers.calledAt(D, 'fy_dev_made_up');
    p.answers.calledAt(D, undefined);
    await p.answers.post(D, row(6, { type: 'yesno' }), { route: 'act', body: { ...YES, id: 'A6' } });
    await flush();
    expect(p.now()).toEqual([]);
  });
});
