/**
 * The model pins over the plugin's state: written once per (login, harness), pruned with their login, a missing file the
 * first run, and an unreadable file reported (never read as empty, never written over).
 */
import { describe, expect, it } from 'bun:test';
import { statePins } from '../../../daemon/adapters/starter-pins.ts';
import { fakePinState } from '../../support/starters.ts';

describe('the model pins of the derived runtimes', () => {
  it('reads a missing file as the first run (empty) and a file as its pins', async () => {
    const first = await statePins(fakePinState(undefined).state, () => {}).read();
    const held = await statePins(fakePinState({ models: { 'claude:a': 'm1' } }).state, () => {}).read();

    expect(first).toEqual({ state: 'read', pins: new Map() });
    expect(held).toEqual({ state: 'read', pins: new Map([['claude:a', 'm1']]) });
  });

  it('records a pair once and never replaces what is there', async () => {
    const held = fakePinState({ models: { 'claude:a': 'm1' } });

    await statePins(held.state, () => {}).record(
      new Map([
        ['claude:a', 'm2'],
        ['claude:b', 'm3'],
      ]),
      new Set(['a', 'b']),
    );

    expect(held.box.value).toEqual({ models: { 'claude:a': 'm1', 'claude:b': 'm3' } });
  });

  it('prunes the pins of a login that is gone, so a later login of the same id starts fresh', async () => {
    const held = fakePinState({ models: { 'claude:a': 'm1', 'codex:a': 'm1', 'claude:b': 'm2', stray: 'x' } });
    const pins = statePins(held.state, () => {});

    // `a` is removed: its pins go (every harness), and so does a key that belongs to no login.
    await pins.record(new Map(), new Set(['b']));
    expect(held.box.value).toEqual({ models: { 'claude:b': 'm2' } });

    // A new login with the id `a` is seen for the first time: it gets the CURRENT model, not the old one.
    await pins.record(new Map([['claude:a', 'm9']]), new Set(['a', 'b']));
    expect(held.box.value).toEqual({ models: { 'claude:a': 'm9', 'claude:b': 'm2' } });
  });

  it('says so, and reports the file, when it exists and cannot be read', async () => {
    const said: string[] = [];

    const read = await statePins(fakePinState(undefined, true).state, sentence => said.push(sentence)).read();

    expect(read).toEqual({ state: 'unreadable', file: 'starter-pins.json' });
    expect(said.join(' ')).toContain('unparsable');
  });

  describe('read once, read again only when the file moved', () => {
    it('reads the file once however many times it is asked', async () => {
      const held = fakePinState({ models: { 'claude:a': 'm1' } });
      const pins = statePins(held.state, () => {});

      const answers = await Promise.all(Array.from({ length: 50 }, async () => await pins.read()));

      expect(held.disk.reads).toBe(1);
      for (const answer of answers) expect(answer).toEqual({ state: 'read', pins: new Map([['claude:a', 'm1']]) });
    });

    it('shares one read between reads that overlap on a missing file', async () => {
      const held = fakePinState(undefined);
      const pins = statePins(held.state, () => {});

      const answers = await Promise.all(Array.from({ length: 3 }, async () => await pins.read()));

      expect(held.disk.reads).toBe(1);
      for (const answer of answers) expect(answer).toEqual({ state: 'read', pins: new Map() });
    });

    it('shares one read between reads that overlap on a stamp too fresh to trust, and keeps nothing after', async () => {
      const held = fakePinState({ models: { 'claude:a': 'm1' } });
      held.disk.settled = false;
      const pins = statePins(held.state, () => {});

      await Promise.all(Array.from({ length: 3 }, async () => await pins.read()));
      expect(held.disk.reads).toBe(1);

      await pins.read();
      expect(held.disk.reads).toBe(2);
    });

    it('sees an edit made on disk', async () => {
      const held = fakePinState({ models: { 'claude:a': 'm1' } });
      const pins = statePins(held.state, () => {});
      await pins.read();

      held.edit({ models: { 'claude:a': 'm7' } });

      expect(await pins.read()).toEqual({ state: 'read', pins: new Map([['claude:a', 'm7']]) });
      expect(held.disk.reads).toBe(2);
    });

    it('sees what the daemon itself recorded', async () => {
      const held = fakePinState({ models: { 'claude:a': 'm1' } });
      const pins = statePins(held.state, () => {});
      await pins.read();

      await pins.record(new Map([['claude:b', 'm2']]), new Set(['a', 'b']));

      expect(await pins.read()).toEqual({
        state: 'read',
        pins: new Map([
          ['claude:a', 'm1'],
          ['claude:b', 'm2'],
        ]),
      });
    });

    it('does not trust a stamp that is too fresh to tell two writes apart', async () => {
      const held = fakePinState({ models: { 'claude:a': 'm1' } });
      held.disk.settled = false;
      const pins = statePins(held.state, () => {});

      await pins.read();
      await pins.read();

      expect(held.disk.reads).toBe(2);
    });

    it('never keeps a file that cannot be read: it is read and reported every time', async () => {
      const said: string[] = [];
      const held = fakePinState(undefined, true);
      const pins = statePins(held.state, sentence => said.push(sentence));

      await pins.read();
      await pins.read();

      expect(held.disk.reads).toBe(2);
      expect(said).toHaveLength(2);
    });
  });
});
