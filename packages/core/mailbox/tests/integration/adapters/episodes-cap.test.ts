import { expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { createMemoryHostFs } from '../../../../kernel/host/state/memory-fs.ts';
import { createStatePort } from '../../../../kernel/host/state/state-port.ts';
import { EpisodesFile } from '../../../contract/episodes.state.ts';
import { MAX_EPISODE_CLAIMS } from '../../../contract/port.ts';
import { EpisodeClaims, episodeHash } from '../../../daemon/lib/episodes.ts';

const AT = '2026-12-21T18:00:00.000Z' as Instant;

/**
 * The real state port enforces the file's `maxBytes`: the full count cap of claims, each as long as a real one (a ferret id, the
 * longest Warden send id), must fit, so it is the COUNT cap that refuses a new episode, never a byte cap well before it (r13).
 */
test('the full cap of real-sized claims fits the episodes file, and only the count cap refuses the next one', async () => {
  const state = createStatePort({
    home: '/invented',
    pluginId: 'mailbox',
    files: [EpisodesFile],
    fs: createMemoryHostFs(),
  });
  const claim = (i: number) => ({
    ferret: `mxxof2fr-${String(i).padStart(8, '0')}`,
    sendId: `warden-episode-${episodeHash(`e${i}`)}`,
    at: AT,
  });
  const claims = Object.fromEntries(
    Array.from({ length: MAX_EPISODE_CLAIMS - 1 }, (_, i) => [episodeHash(`e${i}`), claim(i)]),
  );
  await state.write(EpisodesFile, { claims });
  const store = new EpisodeClaims({ state, now: () => AT, nowMs: () => Date.parse(AT) });

  expect(await store.claim('last', 'mxxof2fr-99999999', `warden-episode-${episodeHash('last')}`)).toBe('claimed');
  expect(await store.claim('one-too-many', 'mxxof2fr-99999999', 's')).toBe('unavailable');
  expect(await store.claim('e0', 'mxxof2fr-99999999', 's')).toBe('taken');
});
