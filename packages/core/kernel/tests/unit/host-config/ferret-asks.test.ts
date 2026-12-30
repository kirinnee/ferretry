/**
 * A ferret asks for a plugin, a person decides (`host/config/ferret-asks.ts`), over the real config writer on a disk in memory: nothing is
 * written before the yes, the yes is the Settings switch, and an ask leaves by itself when it no longer fits.
 */
import { describe, expect, test } from 'bun:test';
import { errorResponse } from '../../../contract/http.ts';
import { LOOK_AGAIN_MS, MAX_OPEN, plainWhy, REFUSED_FOR_MS, RETURN_MS } from '../../../host/config/ferret-asks.ts';
import { type FerretAsksState, memoryFerretAsks } from '../../../host/config/ferret-asks-state.ts';
import { PluginsConfig } from '../../../plugin.ts';
import { ALL_OFF, DISK, HERON, MANIFESTS, MINE, refusal, say, tick, WREN, world } from './ferret-asks-world.ts';

describe('an ask changes nothing', () => {
  test('it stands beside the file, is raised once, and names what comes along and what it brings', async () => {
    const w = await world({ text: MINE });
    const said = await w.wish(['mcp']);
    expect(said).toContain('Asked the owner to turn MCP on (with Skills and Tools).');
    expect(await w.text()).toBe(MINE);
    const ask = await w.one();
    expect(ask).toMatchObject({ phase: 'open', to: 'on', ferret: WREN, ferretName: 'wren', ask: 'A1' });
    expect(ask.plugins?.map(plugin => [plugin.id, plugin.with])).toEqual([
      ['mcp', undefined],
      ['skills', 'MCP'],
      ['tools', 'Skills'],
    ]);
    expect(ask.plugins?.[0]?.brings).toContain('MCP servers');
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]?.title).toBe('Turn on MCP?');
    // The ferret's own words never stand in the item, where a text is drawn with links and marks.
    expect(JSON.stringify(w.raised[0])).not.toContain('lanes');
    w.stop();
  });

  test('an item of the same ferret that waits too is named beside the answer, with the number of this one; Asks that cannot say is no reason to fail', async () => {
    const w = await world();
    w.state.waitsToo = true;
    expect(await w.wish(['board'])).toEndWith(`and do not ask again. Your item A5 waits too (${WREN}, A1).`);
    w.state.besideFails = true;
    expect(await w.wish(['packs'], 'on', HERON)).toEndWith('and do not ask again.');
    w.stop();
  });

  test('the same wish again is the open ask; another wish of the same ferret waits its turn; another ferret does not ask it twice', async () => {
    const w = await world();
    await w.wish(['board']);
    expect(await w.wish(['board'])).toContain('asked for this already');
    expect((await refusal(() => w.wish(['packs']))).code).toBe('asked_already');
    expect((await refusal(() => w.wish(['board'], 'on', HERON))).code).toBe('asked_already');
    expect(await w.wish(['packs'], 'on', HERON)).toContain('Asked the owner');
    expect(w.raised).toHaveLength(2);
    w.stop();
  });

  test('never askable: a core piece, who gets in, a guard to go off, one nobody sorted, one that takes a guard along', async () => {
    const w = await world({ text: 'work: on\n' });
    for (const each of MANIFESTS) w.running[each.id] = true;
    for (const [id, to] of [
      ['gate', 'off'],
      ['access', 'off'],
      ['warden', 'off'],
      ['unsorted', 'off'],
      ['agenda', 'off'],
      ['projects', 'off'],
    ] as const)
      expect([id, (await refusal(() => w.wish([id], to))).code]).toEqual([id, 'not_askable']);
    for (const id of ['access', 'unsorted', 'gate'])
      expect([id, (await refusal(() => w.wish([id], 'on'))).code]).toEqual([id, 'not_askable']);
    expect((await refusal(() => w.wish(['nope']))).code).toBe('unknown_plugin');
    expect(w.raised).toHaveLength(0);
    w.stop();
  });

  test('what is so already is said, and nothing is asked; simple mode and a file that cannot be read refuse', async () => {
    const on = await world({ text: 'work: on\n' });
    on.running.lessons = true;
    expect(await on.wish(['lessons'])).toContain('already on. Nothing was asked.');
    on.running.lessons = false;
    expect(await on.wish(['lessons'])).toContain('next restart');
    on.stop();
    const simple = await world({ text: 'simple: on\nwork: on\n' });
    expect((await refusal(() => simple.wish(['board'], 'off'))).code).toBe('simple_mode');
    simple.stop();
    const broken = await world({ text: 'work: [\n' });
    expect((await refusal(() => broken.wish(['board']))).code).toBe('config_invalid');
    broken.stop();
  });

  test('the reason is one plain line: no link, no picture sign, no credential, at most 280 characters', async () => {
    expect(plainWhy('  I need\n lanes ✅ 🦊 #3 ')).toBe('I need lanes #3');
    for (const bad of [
      '',
      '   ',
      '!!!',
      'see https://example.org',
      'see www.example.org',
      '[press](x)',
      'x '.repeat(200),
    ])
      expect((await refusal(async () => plainWhy(bad))).status).toBe(400);
    expect((await refusal(async () => plainWhy('use password=hunter2hunter2'))).message).toContain('looks like a key');
  });

  test('at most ten wait on the machine', async () => {
    const full: FerretAsksState = {
      refused: [],
      owed: [],
      asks: Array.from({ length: MAX_OPEN }, (_, index) => ({
        id: `x${String(index)}`,
        ferret: WREN,
        wish: 'plugins' as const,
        asked: ['packs'],
        ids: ['packs'],
        to: 'on' as const,
        why: 'because',
        raisedAt: '2026-12-29T18:00:00.000Z',
        phase: 'open' as const,
      })),
    };
    const store = memoryFerretAsks();
    await store.save(full);
    const w = await world({ store });
    expect((await refusal(() => w.wish(['board'], 'on', HERON))).code).toBe('too_many');
    w.stop();
  });
});

describe('a person decides', () => {
  test('yes: the file is switched, the item ends, the ferret is told, and the card goes on with the restart', async () => {
    const w = await world({ text: '# mine\nwork: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    expect(await say(w, 'yes')).toEqual({ status: 200, outcome: 'allowed', restartNeeded: true });
    expect(await w.text()).toBe('# mine\nwork: on\nplugins:\n  board: on\n');
    expect(w.judged).toContain('confirm');
    expect(w.ended).toEqual(['A1']);
    expect(w.closed).toEqual(['approved']);
    expect(w.told.map(each => each.text)).toEqual([
      expect.stringContaining('The owner allowed your ask: Board is turned on'),
    ]);
    expect(await w.one()).toMatchObject({ phase: 'restart' });
    // It runs after the restart: the card leaves and the ferret hears that too.
    w.running.board = true;
    await w.later(LOOK_AGAIN_MS);
    expect((await w.one()).phase).toBe('gone');
    expect(w.told).toHaveLength(2);
    expect(w.told[1]?.text).toBe('Board is on now, as you asked.');
    w.stop();
  });

  test('later puts the restart off; it says nothing more', async () => {
    const w = await world({ text: 'work: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    expect((await refusal(() => say(w, 'later'))).status).toBe(409);
    await say(w, 'yes');
    expect(await say(w, 'later')).toMatchObject({ outcome: 'later' });
    // Only the line of the seconds in which the yes can be taken back is left (ferret-undo.test.ts), and it goes with them.
    expect((await w.list()).map(each => [each.phase, each.undo === undefined])).toEqual([['gone', false]]);
    await w.advance(10_001);
    expect(await w.list()).toEqual([]);
    w.stop();
  });

  test('no: nothing is written, and no ferret may ask for the same for a day; the owner’s own switch stays theirs', async () => {
    const w = await world();
    await w.wish(['board']);
    expect(await say(w, 'no')).toMatchObject({ outcome: 'refused' });
    expect(await w.text()).toBe(ALL_OFF);
    expect(w.judged).toEqual(['discard']);
    expect(w.told[0]?.text).toContain('said no to your ask: Board stays off');
    expect(w.told[0]?.text).toContain('do not ask again in the next 24 hours.');
    const again = await refusal(() => w.wish(['board'], 'on', HERON));
    expect([again.code, again.message]).toEqual([
      'refused_lately',
      expect.stringContaining('may ask again in the next 24 hours.'),
    ]);
    expect(await w.wish(['packs'], 'on', HERON)).toContain('Asked the owner');
    await w.later(REFUSED_FOR_MS + 1);
    expect(await w.wish(['board'], 'on', WREN)).toContain('Asked the owner');
    w.stop();
  });

  test('a refused passkey changes nothing and the ask still waits, off too', async () => {
    const w = await world({
      text: 'work: on\n',
      judge: input =>
        input.act === 'confirm'
          ? { allowed: false, response: errorResponse(403, 'needs a passkey', 'grant_step_up_required') }
          : { allowed: true, mayLoosen: false, claimLoosening: () => false },
    });
    w.running.board = true;
    await w.wish(['board'], 'off');
    const before = (await w.one()).etag;
    expect(await say(w, 'yes')).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    expect(await w.text()).toBe('work: on\n');
    // The same card: the yes after the passkey carries the same etag.
    expect(await w.one()).toMatchObject({ phase: 'open', etag: before });
    w.stop();
  });

  test('who may not change the file may answer nothing', async () => {
    const w = await world({ judge: () => ({ allowed: false, response: errorResponse(403, 'not here', 'forbidden') }) });
    await w.wish(['board']);
    for (const answer of ['yes', 'no'] as const) expect((await say(w, answer)).status).toBe(403);
    expect((await w.one()).phase).toBe('open');
    w.stop();
  });

  test('a yes to another version of the file changes nothing: it is looked at again', async () => {
    const w = await world({ text: 'work: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    const old = await w.one();
    await w.fs.writeAtomic(DISK, 'work: on\nplugins:\n  board: off\n  packs: off\n', 0o600);
    await w.files.reload();
    await tick();
    const stale = await refusal(() => w.answer({ id: old.id, etag: old.etag, answer: 'yes' }));
    expect(stale.message).toContain('look at it again');
    expect(await w.text()).toContain('board: off');
    expect(await say(w, 'yes')).toMatchObject({ outcome: 'allowed' });
    expect(await w.text()).toContain('packs: off');
    w.stop();
  });

  test('while another change waits in the file, a yes says so and changes nothing', async () => {
    const w = await world({ text: 'work: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    await w.files
      .writer()
      .write({ plugin: 'kernel', def: PluginsConfig }, 'work: on\nplugins:\n  board: off\n  loops: on\n', {
        confirmedLoosening: false,
      });
    await w.fs.writeAtomic(DISK, 'simple: off\nwork: on\nplugins:\n  board: off\n  rounds: on\n', 0o600);
    await w.files.reload();
    await tick();
    const read = await w.files.writer().read({ plugin: 'kernel', def: PluginsConfig });
    if (read?.status.state === 'held')
      expect((await refusal(() => say(w, 'yes'))).message).toContain('Another change to the plugins waits');
    w.stop();
  });

  test('answered twice: the second is told it was decided', async () => {
    const w = await world();
    await w.wish(['board']);
    const { id, etag } = await w.one();
    await w.answer({ id, etag, answer: 'no' });
    expect((await refusal(() => w.answer({ id, etag, answer: 'yes' }))).code).toBe('gone');
    expect(await w.text()).toBe(ALL_OFF);
    w.stop();
  });
});

describe('an ask leaves by itself, and says why', () => {
  test('the person made the change by hand', async () => {
    const w = await world({ text: 'work: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    await w.files.writer().write({ plugin: 'kernel', def: PluginsConfig }, 'work: on\nplugins:\n  board: on\n', {
      confirmedLoosening: true,
      byPerson: true,
    });
    await tick();
    expect(await w.one()).toMatchObject({ phase: 'gone', says: 'This change was already made.' });
    expect(w.ended).toEqual(['A1']);
    expect(w.told[0]?.text).toContain('The owner made the change you asked for: Board is turned on');
    w.stop();
  });

  test('its ferret ended or is gone: only after a while, and nobody is told (a word would start it again)', async () => {
    for (const [stands, words] of [
      ['ended', 'has ended'],
      ['gone', 'is gone'],
    ] as const) {
      const w = await world();
      await w.wish(['board']);
      w.standing[WREN] = stands;
      await w.later(1_000);
      expect((await w.one()).phase).toBe('open');
      await w.later(LOOK_AGAIN_MS);
      expect(await w.one()).toMatchObject({ phase: 'gone', says: expect.stringContaining(words) });
      expect(w.told).toEqual([]);
      w.stop();
    }
  });

  test('a ferret that is owed its return keeps its ask, however late its turn is, but not for ever', async () => {
    const w = await world();
    await w.wish(['board']);
    w.standing[WREN] = 'away';
    for (let minute = 0; minute < 6; minute += 1) await w.later(LOOK_AGAIN_MS);
    expect((await w.one()).phase).toBe('open');
    w.standing[WREN] = 'here';
    await w.later(LOOK_AGAIN_MS);
    w.standing[WREN] = 'away';
    await w.later(LOOK_AGAIN_MS);
    await w.later(RETURN_MS - LOOK_AGAIN_MS);
    expect((await w.one()).phase).toBe('open');
    await w.later(LOOK_AGAIN_MS);
    await w.later(LOOK_AGAIN_MS);
    expect(await w.one()).toMatchObject({ phase: 'gone', says: expect.stringContaining('has ended') });
    expect(w.told).toEqual([]);
    w.stop();
  });

  test('a yes, then a restart of the computer: what its ferret has to be told waits until it is back, and is said once', async () => {
    const w = await world();
    await w.wish(['board']);
    await say(w, 'yes');
    const before = w.told.length;
    // The daemon is back with the plugin running; the ferret has not had its turn yet.
    w.running.board = true;
    w.standing[WREN] = 'away';
    for (let minute = 0; minute < 3; minute += 1) await w.later(LOOK_AGAIN_MS);
    expect(w.told).toHaveLength(before);
    w.standing[WREN] = 'here';
    for (let minute = 0; minute < 3; minute += 1) await w.later(LOOK_AGAIN_MS);
    expect(w.told.slice(before).map(each => each.text)).toEqual(['Board is on now, as you asked.']);
    w.stop();
  });

  test('a ferret that was away for a moment (a restart) keeps its ask', async () => {
    const w = await world();
    await w.wish(['board']);
    w.standing[WREN] = 'ended';
    await w.later(1_000);
    w.standing[WREN] = 'here';
    await w.later(LOOK_AGAIN_MS);
    w.standing[WREN] = 'ended';
    await w.later(LOOK_AGAIN_MS);
    expect((await w.one()).phase).toBe('open');
    w.stop();
  });

  test('another plugin would now come along: it no longer means what was shown', async () => {
    const w = await world();
    w.running.tools = true;
    await w.wish(['skills']);
    w.running.tools = false;
    await w.later(LOOK_AGAIN_MS);
    expect((await w.one()).says).toContain('no longer fits');
    expect(w.told[0]?.text).toContain('Ask anew');
    w.stop();
  });

  test('its item was put away in the agenda: that is a no', async () => {
    const w = await world();
    await w.wish(['board']);
    w.dismissed.add(String(w.raised[0]?.raiseKey));
    await w.later(LOOK_AGAIN_MS);
    expect((await w.one()).says).toContain('You put it away');
    expect((await refusal(() => w.wish(['board']))).code).toBe('refused_lately');
    w.stop();
  });

  test('switched back before the restart: nothing is left to start', async () => {
    const w = await world({ text: 'work: on\nplugins:\n  board: off\n' });
    await w.wish(['board']);
    await say(w, 'yes');
    await w.files.writer().write({ plugin: 'kernel', def: PluginsConfig }, 'work: on\nplugins:\n  board: off\n', {
      confirmedLoosening: true,
      byPerson: true,
    });
    await tick();
    expect(await w.one()).toMatchObject({ phase: 'gone', says: 'It was changed back.' });
    w.stop();
  });
});

describe('a daemon that stops in between', () => {
  const kept = async (text: string) => {
    const store = memoryFerretAsks();
    const first = await world({ text, store });
    await first.wish(['board']);
    const held = await store.load();
    await store.save({ ...held, asks: held.asks.map(row => ({ ...row, phase: 'writing' as const })) });
    first.stop();
    return { store, first };
  };

  test('died after the yes, before the file: the card is open again, never "allowed" with nothing changed', async () => {
    const { store } = await kept('work: on\nplugins:\n  board: off\n');
    const w = await world({ store, text: 'work: on\nplugins:\n  board: off\n' });
    expect((await w.one()).phase).toBe('open');
    expect(await say(w, 'yes')).toMatchObject({ outcome: 'allowed' });
    w.stop();
  });

  test('died after the file, before the card: the card says allowed and offers the restart', async () => {
    const { store } = await kept('work: on\nplugins:\n  board: off\n');
    const w = await world({ store, text: 'work: on\nplugins:\n  board: on\n' });
    expect((await w.one()).phase).toBe('restart');
    w.running.board = true;
    await w.later(LOOK_AGAIN_MS);
    expect(w.told.at(-1)?.text).toBe('Board is on now, as you asked.');
    w.stop();
  });

  test('a word that could not be sent is sent at a later look, once', async () => {
    const w = await world();
    await w.wish(['board']);
    w.state.tellFails = true;
    await say(w, 'no');
    expect(w.told).toEqual([]);
    w.state.tellFails = false;
    await w.later(LOOK_AGAIN_MS);
    await w.later(LOOK_AGAIN_MS);
    expect(w.told).toHaveLength(1);
    w.stop();
  });

  test('a store that cannot be read starts empty and asks work again', async () => {
    let held: FerretAsksState | undefined;
    const w = await world({
      store: {
        load: async () => {
          throw new Error('damaged');
        },
        save: async next => {
          held = next;
        },
      },
    });
    await w.wish(['board']);
    expect(held?.asks).toHaveLength(1);
    w.stop();
  });

  test('with Asks off the card still stands, and the item is raised once Asks is there', async () => {
    const w = await world({ noAsks: true });
    await w.wish(['board']);
    expect(await w.one()).not.toHaveProperty('ask');
    w.stop();
    const again = await world({ store: w.store });
    expect(await again.one()).toMatchObject({ ask: 'A1' });
    again.stop();
  });
});
