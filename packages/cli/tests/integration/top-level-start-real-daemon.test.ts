import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ASKER, HELPER, LOOPER, OTHER, topLevelWorld, WHY, WORKER } from './support/top-level-world.ts';

/**
 * A FERRET STARTS A TOP-LEVEL FERRET WITH THE OWNER'S YES (docs/pack-mode.md), through the real `fy` on a real daemon: the real start door, the real
 * Requests, and Start pressed as the app does it, by a paired device. What happens to a question that waits is in `top-level-waits-real-daemon.test.ts`.
 */
setDefaultTimeout(240_000);

const world = topLevelWorld();
const { fleet, agendaOf, open, pressed, press, asks, one } = world;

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
    const host = await world.daemon.call('POST', agendaOf(ASKER.id), pressed(card.id, 'Start'), {
      'x-fy-request-id': crypto.randomUUID(),
    });
    expect(host.text).toContain('Answer this one in the Ferretry app.');
    // Nor does the ferret answer its own question.
    const itself = await world.daemon.fy(ASKER.id, ['agenda', 'done', card.id, '--yes']);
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

    const { records } = JSON.parse((await world.daemon.call('GET', '/v1/audit?limit=200')).text) as {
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
      const done = await world.daemon.fy(ASKER.id, ['new', '--top-level', ...args]);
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
    const other = { folder: world.daemon.home, prompt: 'x', runtime: 'ra', parent: OTHER.id };
    const mismatch = await world.daemon.call('POST', '/v1/ferrets', other, {
      authorization: `Bearer ${world.daemon.tokenOf(ASKER.id)}`,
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

  it('the owner starts one with no question, interactive and with no lead', async () => {
    const before = await fleet();
    const body = {
      folder: world.daemon.home,
      prompt: 'Sweep the yard.',
      runtime: 'ra',
      mode: 'interactive',
      topLevel: true,
    };
    const done = await world.daemon.call(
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
