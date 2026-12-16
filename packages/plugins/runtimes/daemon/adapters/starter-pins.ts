/**
 * {@link StarterPins} over the plugin's own state (`RUNTIMES_PINS`): the model each (login, harness) launched with the first
 * time Ferretry saw it, one small file. Nothing is migrated: a login seen for the first time after this lands is pinned to
 * what it resolves to then, and a MISSING file is exactly that first run (an empty set). A file that exists and cannot be
 * read is never taken for an empty one: it is reported as unreadable, the caller refuses to launch derived runtimes, and the
 * file is never written over.
 *
 * It is read on every runtimes list, show and start and every config evaluation, so the adapter keeps the last good read
 * and trusts it only while the file's own version stamp (one `lstat`, no read) is unchanged and old enough that no later
 * write can share it. A write by this adapter, a file edited on disk or a missing file is never served from the copy, and
 * a file that cannot be read is never kept: it is read, and reported, again every time. Reads that overlap while no stamp can
 * be trusted (a missing file, a stamp too fresh to settle) share the one read under way ONLY while they saw the same stamp
 * (or the same missing file): a read that sees another one, because the file was replaced since, reads for itself, so it never
 * gets bytes older than a read that started at that moment would. Nothing is kept after the read.
 */
import type { StatePort, StateVersion } from '@ferretry/kernel/contract';
import { RUNTIMES_PINS } from '../../contract/index.ts';
import { loginOfPinKey } from '../lib/account/derived-runtimes.ts';
import type { PinsReading, StarterPins } from './runtimes-config-files.ts';

export function statePins(
  state: Pick<StatePort, 'read' | 'update' | 'version'>,
  warn: (sentence: string) => void,
): StarterPins {
  /** The last good answer (or the read still under way) and the settled stamp of the file it was read under. */
  let kept: { readonly etag: string; readonly answer: Promise<PinsReading> } | undefined;

  /**
   * The read under way for a file with no trustworthy stamp, and the stamp it was started under: shared by overlapping
   * reads that saw that same stamp, dropped the moment it ends.
   */
  let loading: { readonly stamp: string; readonly answer: Promise<PinsReading> } | undefined;

  const load = async (): Promise<PinsReading> => {
    const read = await state.read(RUNTIMES_PINS);
    if (!read.ok) {
      warn(
        `the model pins of the derived runtimes could not be read (${read.error.reason}); they are refused until they can`,
      );
      return { state: 'unreadable', file: read.error.file };
    }
    return { state: 'read', pins: new Map(Object.entries(read.value?.models ?? {})) };
  };

  const loadShared = (stamp: string): Promise<PinsReading> => {
    if (loading?.stamp === stamp) return loading.answer;
    const started = {
      stamp,
      answer: load().finally(() => {
        if (loading === started) loading = undefined;
      }),
    };
    loading = started;
    return started.answer;
  };

  return {
    read: async () => {
      // The stamp is taken BEFORE the read: a file that changes in between leaves the answer under an older stamp, which the
      // next read finds moved and reads again. Reads that arrive while one is under way share it.
      let stamp: StateVersion | undefined;
      try {
        stamp = await state.version(RUNTIMES_PINS);
      } catch {
        // A stamp that cannot be taken says nothing about which file a read would find: it joins no other read.
        return await load();
      }
      const etag = stamp?.settled === true ? stamp.etag : undefined;
      if (etag === undefined) return await loadShared(stamp === undefined ? 'missing' : `unsettled:${stamp.etag}`);
      if (kept?.etag === etag) return await kept.answer;
      const entry = { etag, answer: load() };
      kept = entry;
      const answer = await entry.answer;
      // A file that cannot be read is never kept: it is read, and reported, again every time (a missing file has no stamp).
      if (kept === entry && answer.state === 'unreadable') kept = undefined;
      return answer;
    },
    record: async (firstSeen, present) => {
      kept = undefined;
      loading = undefined;
      // Inside the file's own chain, so two reads that both saw a pair for the first time record ONE model for it (the
      // first writer's), and a login that is gone takes its pins with it: a later login of the same id starts fresh.
      const updated = await state.update(RUNTIMES_PINS, current => {
        const kept = Object.entries(current?.models ?? {}).filter(([key]) => {
          const login = loginOfPinKey(key);
          return login !== undefined && present.has(login);
        });
        const held = Object.fromEntries(kept);
        const fresh = [...firstSeen].filter(([key]) => held[key] === undefined);
        return { models: { ...held, ...Object.fromEntries(fresh) } };
      });
      loading = undefined;
      if (!updated.ok) warn(`the model pins of the derived runtimes could not be recorded (${updated.error.reason})`);
    },
  };
}
