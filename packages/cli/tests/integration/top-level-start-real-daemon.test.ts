import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type PairedDevice, pairedDevice } from './support/paired-device.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A FERRET STARTS A TOP-LEVEL FERRET WITH THE OWNER'S YES (docs/pack-mode.md), through the real `fy` on a real daemon: the real start door, the real
 * Requests, and Start pressed as the app does it, by a paired device. The harness programs are stand-ins on the `PATH` (invented names only).
 */
setDefaultTimeout(240_000);

const ASKER = { id: 'fx-asker', mode: 'interactive' } as const;
const HELPER = { id: 'fx-helper', mode: 'interactive', parent: ASKER.id } as const;
const WORKER = { id: 'fx-worker', mode: 'auto', parent: ASKER.id } as const;
const LOOPER = { id: 'fx-alone', mode: 'auto' } as const;
const OTHER = { id: 'fx-other', mode: 'interactive' } as const;
const MODELS = (first: string) => `models:\n  - claude-opus-5-5\n  - claude-sonnet-5-5\ndefault: ${first}\n`;
const WHY = ['--why', 'It is work of its own.'];

let daemon: RealDaemon;
let app: PairedDevice;
beforeAll(async () => {
  app = await pairedDevice();
  daemon = await bootRealDaemon(
    [ASKER, HELPER, WORKER, LOOPER, OTHER],
    {
      ...app.seed,
      'config/logins/la.yaml': 'harness: claude-code\nstore: ferretry\n',
      'config/model-sets/set-a.yaml': MODELS('claude-opus-5-5'),
      'config/profiles/pa.yaml': 'contents:\n  - modelSets/set-a\n',
      'config/runtimes/ra.yaml': 'login: la\nprofile: pa\n',
      'config/runtimes.yaml': 'defaultRuntime: ra\n',
      'state/logins/credentials/la/.credentials.json': JSON.stringify({
        claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: 4_102_444_800_000 },
      }),
      // This one is held to secure browsing.
      [`state/ferrets/${OTHER.id}/details.json`]: JSON.stringify({ format: 1, options: { secureBrowser: true } }),
      'config/packs.yaml': 'routing:\n  prompt: "Everyday coding: claude-opus-5-5."\n',
    },
    { programs: { claude: '#!/bin/sh\nexec sleep 600\n' } },
  );
  // A device that opens without its passkey: what a passkey guards is Gate's own test.
  expect((await daemon.call('PATCH', '/v1/security', { unlockOnOpen: false })).status).toBe(200);
});
afterAll(async () => await daemon?.dispose());

interface Row {
  readonly id: string;
  readonly name: string;
  readonly parent?: string;
  readonly mode?: string;
  readonly secureBrowser?: boolean;
  readonly fast?: boolean;
}
const fleet = async (): Promise<Row[]> => {
  const body = JSON.parse((await daemon.call('GET', '/v1/ferrets')).text) as Row[] | { ferrets: Row[] };
  return Array.isArray(body) ? body : body.ferrets;
};
const agendaOf = (ferret: string) => `/v1/ferrets/${ferret}/agenda`;
interface Card {
  readonly id: string;
  readonly text: string;
}
/** The top-level questions of this ferret that wait for the owner. */
const open = async (ferret: string): Promise<Card[]> => {
  const { items } = JSON.parse((await daemon.call('GET', agendaOf(ferret))).text) as { items: { id: string }[] };
  return items
    .map(item => ({ id: item.id, text: JSON.stringify(item) }))
    .filter(each => each.text.includes('start a top-level ferret'));
};
const pressed = (id: string, choice: string, note?: string) => ({
  action: 'resolve',
  id,
  response: { kind: 'multiple-choice', choice },
  askVersion: 1,
  ...(note === undefined ? {} : { note }),
});
const press = async (ferret: string, id: string, choice: string, note?: string) =>
  await app.call(daemon, 'POST', agendaOf(ferret), pressed(id, choice, note));
const asks = async (who: string, brief: string, ...more: string[]) =>
  await daemon.fy(who, ['new', '--top-level', '--runtime', 'ra', ...WHY, ...more, brief]);
const one = async (ferret: string): Promise<Card> => {
  const cards = await open(ferret);
  expect(cards).toHaveLength(1);
  const card = cards[0] as Card;
  // The list holds its first lines; the item itself holds its tabs.
  const shown = await daemon.call('GET', `${agendaOf(ferret)}/${card.id}/document`);
  expect(shown.status, shown.text).toBe(200);
  return { id: card.id, text: `${card.text}\n${shown.text}` };
};

describe('a ferret asks for a top-level ferret', () => {
  it('starts nothing before the yes, shows the whole start, and a press starts it once with no lead', async () => {
    const before = await fleet();
    const asked = await asks(ASKER.id, 'Look after the garden site, all of it.', '--name', 'gardener');
    expect(asked.code, asked.err).toBe(0);
    expect(await fleet()).toHaveLength(before.length);

    const card = await one(ASKER.id);
    for (const said of ['Look after the garden site, all of it.', 'Login: la', 'claude-opus-5-5', 'Rights: it '])
      expect(card.text).toContain(said);
    expect(card.text).toContain('"Start"');
    expect(card.text).not.toContain('"Always"');
    expect(card.text).not.toContain('Fast mode');

    // The machine's own token is one that a ferret can have too.
    const host = await daemon.call('POST', agendaOf(ASKER.id), pressed(card.id, 'Start'), {
      'x-fy-request-id': crypto.randomUUID(),
    });
    expect(host.text).toContain('Answer this one in the Ferretry app.');
    // Nor does the ferret answer its own question.
    const itself = await daemon.fy(ASKER.id, ['agenda', 'done', card.id, '--yes']);
    expect(itself.code).not.toBe(0);
    expect(await fleet()).toHaveLength(before.length);

    const [first, second] = await Promise.all([press(ASKER.id, card.id, 'Start'), press(ASKER.id, card.id, 'Start')]);
    expect([first.status, second.status], first.text + second.text).toContain(200);
    const fresh = (await fleet()).filter(row => !before.some(each => each.id === row.id));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.parent).toBeUndefined();
    expect(JSON.stringify(fresh[0])).toContain('interactive');
    // Who pressed reads the name of the ferret that runs now, as the list shows it.
    const name = String(fresh[0]?.name);
    expect(first.text + second.text).toContain(`"did":"Started: ${name.charAt(0).toUpperCase()}${name.slice(1)}"`);
    // What the login last saved does not count: the question said nothing of fast mode.
    expect(fresh[0]?.fast).toBe(false);
    expect(await open(ASKER.id)).toEqual([]);

    const { records } = JSON.parse((await daemon.call('GET', '/v1/audit?limit=200')).text) as {
      records: { event: string; subject?: string; actor?: unknown; detail?: Record<string, unknown> }[];
    };
    const line = records.filter(each => each.detail?.askedBy === ASKER.id);
    expect(line).toHaveLength(1);
    expect(line[0]).toMatchObject({ subject: fresh[0]?.id, actor: { kind: 'device' } });
  });

  it('a No runs nothing', async () => {
    const before = await fleet();
    expect((await asks(ASKER.id, 'Paint the shed.')).code).toBe(0);
    const answer = await press(ASKER.id, (await one(ASKER.id)).id, 'Not now', 'tomorrow');
    expect(answer.status, answer.text).toBe(200);
    expect(await fleet()).toHaveLength(before.length);
    expect(await open(ASKER.id)).toEqual([]);
  });

  it('another brief is another question, and only the newest waits', async () => {
    expect((await asks(ASKER.id, 'Paint the shed.')).code).toBe(0);
    const old = await one(ASKER.id);
    expect((await asks(ASKER.id, 'Paint the fence.')).code).toBe(0);
    const now = await one(ASKER.id);
    expect(now.id).not.toBe(old.id);
    expect(now.text).toContain('Paint the fence.');
    const before = await fleet();
    await press(ASKER.id, old.id, 'Start');
    expect(await fleet()).toHaveLength(before.length);
    await press(ASKER.id, now.id, 'Not now');
  });

  it('an interactive helper may ask, and its card names its lead', async () => {
    expect((await asks(HELPER.id, 'Paint the gate.')).code).toBe(0);
    const card = await one(HELPER.id);
    expect(card.text).toContain('a helper of');
    await press(HELPER.id, card.id, 'Not now');
  });

  it.each([WORKER.id, LOOPER.id])('%s works by itself: it is sent to its lead and nobody is asked', async id => {
    const before = await fleet();
    const asked = await asks(id, 'Paint the roof.');
    expect(asked.code).not.toBe(0);
    expect(asked.err + asked.out).toContain('tell your lead');
    expect(await open(id)).toEqual([]);
    expect(await fleet()).toHaveLength(before.length);
  });

  it('refuses what the owner could not judge, before they are asked', async () => {
    const bad = async (...args: string[]) => {
      const done = await daemon.fy(ASKER.id, ['new', '--top-level', ...args]);
      expect(done.code, done.out).not.toBe(0);
      return done.err + done.out;
    };
    expect(await bad('--runtime', 'ra', 'x')).toContain('--why');
    expect(await bad('--runtime', 'ra', '--mode', 'auto', ...WHY, 'x')).toContain('interactive');
    expect(await bad('--runtime', 'ra', '--parent', OTHER.id, ...WHY, 'x')).toContain('no lead');
    // The yes runs as the owner: a task would change hands with nobody having read it.
    expect(await bad('--runtime', 'ra', '--task', 'F12', ...WHY, 'x')).toContain('takes no task');
    expect(await bad('--runtime', 'ra', '--rc', ...WHY, 'x')).toContain('no remote control');
    expect(await bad('--runtime', 'ra', '--allow-scratch', ...WHY, 'x')).toContain('no temporary folder');
    const other = { folder: daemon.home, prompt: 'x', runtime: 'ra', parent: OTHER.id };
    const mismatch = await daemon.call('POST', '/v1/ferrets', other, {
      authorization: `Bearer ${daemon.tokenOf(ASKER.id)}`,
      'x-fy-request-id': crypto.randomUUID(),
    });
    expect(mismatch.text).toContain('parent_mismatch');
    expect(await open(ASKER.id)).toEqual([]);
  });

  it('a ferret held to secure browsing starts one that is held to it too, and the card says so', async () => {
    const before = await fleet();
    expect(before.find(row => row.id === OTHER.id)?.secureBrowser).toBe(true);
    expect((await asks(OTHER.id, 'Paint the bench.')).code).toBe(0);
    const card = await one(OTHER.id);
    expect(card.text).toContain('Browser: secure');
    const answer = await press(OTHER.id, card.id, 'Start');
    expect(answer.status, answer.text).toBe(200);
    const fresh = (await fleet()).filter(row => !before.some(each => each.id === row.id));
    expect(fresh.map(row => [row.parent, row.secureBrowser])).toEqual([[undefined, true]]);
  });

  it('fast mode stands on the card when it is asked for, and the new ferret has it', async () => {
    const before = await fleet();
    expect((await asks(ASKER.id, 'Paint the gutter.', '--fast')).code).toBe(0);
    const card = await one(ASKER.id);
    expect(card.text).toContain('Fast mode: on, which can cost more');
    const answer = await press(ASKER.id, card.id, 'Start');
    expect(answer.status, answer.text).toBe(200);
    const fresh = (await fleet()).filter(row => !before.some(each => each.id === row.id));
    expect(fresh.map(row => row.fast)).toEqual([true]);
  });

  it('a model that was changed under a card that waits: Start runs nothing, and the next card names the new one', async () => {
    expect((await asks(ASKER.id, 'Paint the wall.')).code).toBe(0);
    const old = await one(ASKER.id);
    expect(old.text).toContain('Model: claude-opus-5-5');
    const put = await daemon.call('PUT', '/v1/config/file', {
      path: 'model-sets/set-a.yaml',
      text: MODELS('claude-sonnet-5-5'),
    });
    expect(put.status, put.text).toBe(200);
    // Another ferret's card reads the same place: once it says the new one, the change is there.
    const until = Date.now() + 60_000;
    let seen = '';
    for (let round = 0; !seen.includes('Model: claude-sonnet-5-5') && Date.now() < until; round += 1) {
      expect((await asks(HELPER.id, `Paint the step, ${String(round)}.`)).code).toBe(0);
      seen = (await one(HELPER.id)).text;
    }
    expect(seen).toContain('Model: claude-sonnet-5-5');
    await press(HELPER.id, (await one(HELPER.id)).id, 'Not now');
    const before = await fleet();
    const answer = await press(ASKER.id, old.id, 'Start');
    expect(answer.text).toContain('was changed since this was asked');
    expect(await fleet()).toHaveLength(before.length);
    const gone = Date.now() + 30_000;
    while ((await open(ASKER.id)).length > 0 && Date.now() < gone) await Bun.sleep(250);
    expect(await open(ASKER.id)).toEqual([]);
  });

  it('a ferret that has ended takes its question with it', async () => {
    expect((await asks(OTHER.id, 'Paint the door.')).code).toBe(0);
    await one(OTHER.id);
    expect((await daemon.call('POST', `/v1/ferrets/${OTHER.id}/stop`, {})).status).toBe(200);
    const until = Date.now() + 90_000;
    while ((await open(OTHER.id)).length > 0 && Date.now() < until) await Bun.sleep(1_000);
    expect(await open(OTHER.id)).toEqual([]);
  });

  it('the owner starts one with no question, interactive and with no lead', async () => {
    const before = await fleet();
    const body = { folder: daemon.home, prompt: 'Sweep the yard.', runtime: 'ra', mode: 'interactive', topLevel: true };
    const done = await daemon.call(
      'POST',
      '/v1/ferrets',
      { ...body, detach: true },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(done.status, done.text).toBe(201);
    const fresh = (await fleet()).filter(row => !before.some(each => each.id === row.id));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.parent).toBeUndefined();
    expect(JSON.stringify(fresh[0])).toContain('interactive');
  });
});
