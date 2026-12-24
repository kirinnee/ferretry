import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { governedDeviceStanding } from '@ferretry/core-gate/contract/testing';
import type { ApplyingAnswer } from '../../../contract/v2/index.ts';
import { AnswerInputSchema } from '../../../contract/v2/index.ts';
import { agentIn, device, human } from './routes/support.ts';
import { bodyOf, type RequestsRig, requestsRig } from './requests/support.ts';

/**
 * A yes on the agenda says whether the device that gave it may start ferrets. Asks reads it from the call's own grants (never the body), stores
 * it with the answer, hands the SAME value to the raiser's hook and to the answers feed, and keeps it across a restart.
 */
const FERRET = 'f-mark';
const LIMITED = { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } };

let r: RequestsRig;
const seen: ApplyingAnswer[] = [];
let hookedOn: unknown;
/** The raiser's hook, on the service as it stands now (a restart makes a new one). */
const hookUp = (): void => {
  const service = r.rig.service();
  if (hookedOn === service) return;
  hookedOn = service;
  service.view(FERRET).registerSource({
    apply: async (answer: ApplyingAnswer) => {
      seen.push(answer);
      return 'applied';
    },
  } as never);
};
beforeAll(async () => {
  r = await requestsRig();
});
afterAll(async () => await r.dispose());

/** A ferret's own item with a choice, and the etag the owner reads it at. */
const raise = async (title: string) => {
  const who = agentIn(FERRET);
  const topic = bodyOf(await r.send('POST', '/v1/topics', who, { topic: { title, premise: 'P', tabs: [] } })) as {
    id: string;
  };
  const made = bodyOf(
    await r.send('POST', '/v1/agendas', who, {
      item: {
        topic: topic.id,
        title,
        type: 'choice',
        options: [{ label: 'Small' }, { label: 'Large' }],
        recommended: 'Small',
        why: 'It is cheaper.',
        about: 'The relay size is open.',
        where: 'Both sizes fit.',
        need: 'not-needed',
        tabs: 'not-needed',
        after: 'It is ordered.',
      },
    }),
  ) as { id: string; etag: string };
  return made;
};

/** The owner's click, from `who`: returns the status, what the raiser's hook was handed, and the row the feed then shows. */
const answeredBy = async (who: object, title: string, extra: Record<string, unknown> = {}) => {
  hookUp();
  const made = await raise(title);
  const before = seen.length;
  const sent = await r.send('POST', `/v1/agendas/${made.id}/answer`, who, {
    etag: made.etag,
    reply: { type: 'choice', choice: 'small' },
    ...extra,
  });
  const hooked = seen.slice(before).at(-1);
  const feed = async () =>
    (
      await r.rig
        .service()
        .view(FERRET)
        .answers({ ask: made.id as never })
    ).rows[0];
  return { status: sent.status, body: sent.body, hooked, feed, id: made.id };
};

describe('a yes says whether the device may start ferrets', () => {
  test('a --limited device (fleet.use only): the hook and the feed both say false, and so does the feed after a restart', async () => {
    const out = await answeredBy(governedDeviceStanding('phone-a', { stepUp: true, grants: LIMITED }), 'Limited yes');
    expect(out.status).toBe(200);
    expect(out.hooked?.mayStartFerrets).toBe(false);
    const row = await out.feed();
    expect(row?.mayStartFerrets).toBe(false);
    expect(row?.answerId).toBe(out.hooked?.answerId as never);
    expect(row?.by).toBe('device:phone-a');
    await r.restart();
    expect((await out.feed())?.mayStartFerrets).toBe(false);
  });

  test('a device holding fleet.configure: true in the hook, the feed and after a restart', async () => {
    const out = await answeredBy(governedDeviceStanding('phone-b', { stepUp: true }), 'Full yes');
    expect(out.hooked?.mayStartFerrets).toBe(true);
    expect((await out.feed())?.mayStartFerrets).toBe(true);
    await r.restart();
    expect((await out.feed())?.mayStartFerrets).toBe(true);
  });

  test('the host and a device whose grants are unreadable leave it absent: nothing is guessed', async () => {
    const host = await answeredBy(human, 'Host yes');
    expect(host.hooked?.by).toBe('host');
    expect(host.hooked && 'mayStartFerrets' in host.hooked).toBe(false);
    expect((await host.feed()) && 'mayStartFerrets' in ((await host.feed()) as object)).toBe(false);
    const unreadable = await answeredBy(device('phone-c'), 'Unreadable yes');
    expect(unreadable.hooked?.by).toBe('device:phone-c');
    expect(unreadable.hooked && 'mayStartFerrets' in unreadable.hooked).toBe(false);
    expect((await unreadable.feed()) && 'mayStartFerrets' in ((await unreadable.feed()) as object)).toBe(false);
  });

  test('the body cannot say it: a reply that names the mark is refused, nothing is recorded', async () => {
    const out = await answeredBy(governedDeviceStanding('phone-d', { stepUp: true, grants: LIMITED }), 'Forged yes', {
      mayStartFerrets: true,
    });
    expect(out.status).toBe(400);
    expect(out.hooked).toBeUndefined();
    expect(await out.feed()).toBeUndefined();
  });

  test('the right as it was when the device answered is kept: the mark is not worked out again on read', async () => {
    const out = await answeredBy(governedDeviceStanding('phone-e', { stepUp: true }), 'Kept yes');
    await r.restart();
    // The device would be limited now; the old answer keeps what it was told when it answered.
    expect((await out.feed())?.mayStartFerrets).toBe(true);
  });
});

describe('a build from before the mark still reads every answer', () => {
  test("today's feed query and today's strict reading of the answer see the same rows: the mark lives in a row of an existing table", async () => {
    const out = await answeredBy(governedDeviceStanding('phone-f', { stepUp: true, grants: LIMITED }), 'Going back');
    expect(out.status).toBe(200);
    const old = await r.rig.store().rows<{ answer_id: string; ask_id: number; by: string; answer_json: string }>({
      // The query of the build before this one, word for word.
      sql: 'SELECT a.answer_id, a.seq, a.ask_id, a.by, a.answer_json, a.at, a.raise_key FROM ask_acts a WHERE a.raiser = ? AND a.seq > ? ORDER BY a.seq LIMIT 500',
      params: [FERRET, 0],
    });
    expect(old.length).toBeGreaterThan(0);
    // Its strict reading of every answer still holds: no key was added inside the answer.
    for (const row of old) expect(() => AnswerInputSchema.parse(JSON.parse(row.answer_json))).not.toThrow();
    // The mark is beside it, in `counters`, a table every build has: no schema statement was appended.
    const marks = await r.rig.store().rows<{ name: string; value: number }>({
      sql: "SELECT name, value FROM counters WHERE name LIKE 'may-start:%' LIMIT 50",
      params: [],
    });
    expect(marks.length).toBeGreaterThan(0);
  });
});

/**
 * The mark survives every road an answer takes after the click: a reply that outlives the raiser's deadline and lands late, one the daemon
 * left out when it restarted, and one the sweep settles once it is overdue. Each of these builds the act again from what was stored.
 */
describe('a late answer keeps the mark it was given', () => {
  const outer: { r: RequestsRig | undefined; hookedOn: unknown } = { r: undefined, hookedOn: undefined };
  const gate = () => {
    let release!: () => void;
    const open = new Promise<void>(resolve => (release = resolve));
    return { open, release };
  };
  beforeAll(async () => {
    Object.assign(outer, { r, hookedOn });
    r = await requestsRig({ applyDeadlineMs: 60 });
    hookedOn = undefined;
  });
  afterAll(async () => {
    await r.dispose();
    ({ r, hookedOn } = outer as { r: RequestsRig; hookedOn: unknown });
  });
  const LIMITED_DEVICE = () => governedDeviceStanding('phone-late', { stepUp: true, grants: LIMITED });

  /** The raiser's hook: the FIRST call is held until released, so the click times out; later calls answer at once. */
  const slowRaiser = () => {
    const held = gate();
    const applied: ApplyingAnswer[] = [];
    const register = (): void =>
      void r.rig
        .service()
        .view(FERRET)
        .registerSource({
          apply: async (answer: ApplyingAnswer) => {
            applied.push(answer);
            if (applied.length === 1) await held.open;
            return 'applied';
          },
        } as never);
    return { held, applied, register };
  };
  const clickAndTimeOut = async (title: string) => {
    const made = await raise(title);
    const sent = await r.send('POST', `/v1/agendas/${made.id}/answer`, LIMITED_DEVICE(), {
      etag: made.etag,
      reply: { type: 'choice', choice: 'small' },
    });
    expect(sent.status).toBe(503);
    return made;
  };
  const feedRow = async (id: string) =>
    (
      await r.rig
        .service()
        .view(FERRET)
        .answers({ ask: id as never })
    ).rows[0];
  const until = async (done: () => Promise<boolean>): Promise<void> => {
    for (let tries = 0; tries < 5000 && !(await done()); tries += 1)
      await new Promise(resolve => setImmediate(resolve));
  };

  test('landing late: the raiser finishes after the deadline, and the recorded answer says false', async () => {
    const raiser = slowRaiser();
    raiser.register();
    const made = await clickAndTimeOut('Late landing');
    raiser.held.release();
    await until(async () => (await feedRow(made.id)) !== undefined);
    expect(raiser.applied[0]?.mayStartFerrets).toBe(false);
    expect((await feedRow(made.id))?.mayStartFerrets).toBe(false);
  });

  test('a restart in the middle: the daemon comes back, settles the answer with the raiser, and it still says false', async () => {
    const raiser = slowRaiser();
    raiser.register();
    const made = await clickAndTimeOut('Restart in the middle');
    await r.restart();
    const again = slowRaiser();
    again.held.release();
    again.register();
    await r.rig.service().exclusive(made.id, async () => undefined);
    expect(again.applied.at(0)?.mayStartFerrets).toBe(false);
    expect((await feedRow(made.id))?.mayStartFerrets).toBe(false);
    raiser.held.release();
  });

  test('overdue: the sweep settles the answer again with the raiser and the mark is the one stored', async () => {
    const raiser = slowRaiser();
    raiser.register();
    const made = await clickAndTimeOut('Overdue');
    r.at += 60 * 60_000;
    expect(await r.rig.service().settleOverdue(made.id as never)).toBe(true);
    expect(raiser.applied.at(1)?.mayStartFerrets).toBe(false);
    expect((await feedRow(made.id))?.mayStartFerrets).toBe(false);
    raiser.held.release();
  });
});
