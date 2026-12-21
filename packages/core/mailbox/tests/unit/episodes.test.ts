import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { err } from '@ferretry/std';
import { EpisodesFile } from '../../contract/episodes.state.ts';
import { EPISODE_RETENTION_DAYS, MAX_EPISODE_CLAIMS } from '../../contract/port.ts';
import { EpisodeClaims, episodeHash } from '../../daemon/lib/episodes.ts';

const T0 = Date.parse('2026-12-21T18:00:00.000Z');
const DAY = 24 * 60 * 60_000;

function claims(folder = new MemoryStateFolder()) {
  let nowMs = T0;
  const state = folder.port([EpisodesFile]);
  const store = new EpisodeClaims({
    state,
    now: () => new Date(nowMs).toISOString() as Instant,
    nowMs: () => nowMs,
  });
  return {
    store,
    state,
    folder,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe('the Mailbox claims each Warden episode once, for any ferret', () => {
  test('a second claim of an episode is taken, whoever and whatever send it is for; another episode is free', async () => {
    const { store } = claims();

    expect(await store.claim('warden-ci:conflict|o/r#7|a', 'f1', 's1')).toBe('claimed');
    expect(await store.claim('warden-ci:conflict|o/r#7|a', 'f2', 's2')).toBe('taken');
    expect(await store.claim('warden-ci:conflict|o/r#7|a', 'f1', 's1')).toBe('taken');
    expect(await store.claim('warden-ci:conflict|o/r#7|b', 'f2', 's2')).toBe('claimed');
  });

  test('two claims at once of one episode for two ferrets: exactly one is claimed', async () => {
    const { store } = claims();

    const answers = await Promise.all([store.claim('e', 'f1', 's1'), store.claim('e', 'f2', 's2')]);

    expect(answers.sort()).toEqual(['claimed', 'taken']);
  });

  test('a claim outlives the process: a new store over the same file still finds it', async () => {
    const first = claims();
    await first.store.claim('e', 'f1', 's1');

    const again = claims(first.folder);

    expect(await again.store.claim('e', 'f2', 's2')).toBe('taken');
  });

  test('only the hash of an episode is stored, never its words', async () => {
    const { store, state } = claims();
    await store.claim('warden-ci:secret-branch', 'f1', 's1');

    const read = await state.read(EpisodesFile);

    expect(read.ok ? (read.value?.claims as unknown) : undefined).toEqual({
      [episodeHash('warden-ci:secret-branch')]: { ferret: 'f1', sendId: 's1', at: new Date(T0).toISOString() },
    });
    expect(JSON.stringify(read)).not.toContain('secret-branch');
  });

  test('a release gives back only the claim it names: another ferret or send keeps it', async () => {
    const { store } = claims();
    await store.claim('e', 'f1', 's1');

    await store.release('e', 'f2', 's1');
    await store.release('e', 'f1', 's2');
    expect(await store.claim('e', 'f3', 's3')).toBe('taken');

    await store.release('e', 'f1', 's1');
    expect(await store.claim('e', 'f3', 's3')).toBe('claimed');
  });

  test(`a claim lives ${EPISODE_RETENTION_DAYS} days, then is pruned by the next claim`, async () => {
    const { store, advance } = claims();
    await store.claim('e', 'f1', 's1');

    advance(EPISODE_RETENTION_DAYS * DAY - 1);
    expect(await store.claim('e', 'f2', 's2')).toBe('taken');
    advance(1);
    await store.claim('other', 'f2', 's2');
    expect(await store.claim('e', 'f2', 's2')).toBe('claimed');
  });

  test('at the cap a NEW episode is refused (silence), and no live claim is forgotten to make room', async () => {
    const { store, state } = claims();
    const full = Object.fromEntries(
      Array.from({ length: MAX_EPISODE_CLAIMS }, (_, i) => [
        episodeHash(`e${i}`),
        { ferret: 'f', sendId: `s${i}`, at: new Date(T0).toISOString() },
      ]),
    );
    await state.write(EpisodesFile, { claims: full });

    expect(await store.claim('new', 'f1', 's1')).toBe('unavailable');
    expect(await store.claim('e0', 'f1', 's1')).toBe('taken');
  });

  test('a file that cannot be read or written refuses every claim, and a release that fails keeps the claim', async () => {
    const damaged = new EpisodeClaims({
      state: { update: async () => err({ code: 'store_damaged', sentence: 'damaged' }) as never },
      now: () => new Date(T0).toISOString() as Instant,
      nowMs: () => T0,
    });
    const throwing = new EpisodeClaims({
      state: {
        update: async () => {
          throw new Error('disk');
        },
      },
      now: () => new Date(T0).toISOString() as Instant,
      nowMs: () => T0,
    });

    expect(await damaged.claim('e', 'f1', 's1')).toBe('unavailable');
    expect(await throwing.claim('e', 'f1', 's1')).toBe('unavailable');
    await throwing.release('e', 'f1', 's1');
  });
});
