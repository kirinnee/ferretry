/**
 * ONE PROJECT'S FILE SEARCH, READ AS THE PERSON TYPES.
 *
 * Three readings, never two: nothing read yet, a failed read (the last good answer kept on screen beside the daemon's
 * sentence, so a hiccup does not blank the list), and an answer. A read is abandoned when the text moves on, and a typed
 * burst is one read: the daemon searches in memory, but a phone over a relay pays a round trip per keystroke.
 *
 * STALE-WHILE-REVALIDATE IS THE DAEMON'S, AND THIS FOLLOWS IT. An answer carries `rebuilding: true` while a newer index is
 * being built; the page keeps showing the old one and asks the (cheap) status route until the build is over, then reads
 * again. The same is true after Rescan, which only starts a build.
 *
 * THE COMPUTER COMES BACK: words typed while the link was down, or in the very moment it came up, are asked for once more by the page itself,
 * once, and only while the box still holds them. A read that was answered, or refused, is not asked again.
 */
import { useComputerBack } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectFilesAnswer } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { filesStatus, findFiles, isRefusal, rescanFiles } from './finder-api.ts';
import { searchText } from './finder-model.ts';

/** Wait for a typed burst to stop before asking; the first read of a mount is immediate. */
const FINDER_DEBOUNCE_MS = 150;
/** How often a running build is asked about. */
const FINDER_POLL_MS = 1_500;

export interface FileFinderState {
  /** The last good answer, whatever it was for: it stays while a newer one is read. */
  readonly answer: ProjectFilesAnswer | null;
  /** The search text `answer` is for. */
  readonly answeredFor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** A build is running, started by this page or noticed on an answer, and this page can still ask how it is going. */
  readonly rebuilding: boolean;
  /**
   * The daemon REFUSED the look at a build this page started or noticed (a folder outside the home asks `filesystem.configure`
   * again, and a per-act confirmation is spent by the Rescan that started the build). The build may still be running; the page
   * stops saying "Updating…", says why, and Rescan is offered again.
   */
  readonly refused: string | null;
  readonly rescan: () => void;
  /** Whether ordinary dot-files are listed (the person's switch; private files are never listed either way). */
  readonly showHidden: boolean;
  readonly setShowHidden: (value: boolean) => void;
}

export interface FileFinderTimings {
  readonly debounceMs?: number;
  readonly pollMs?: number;
}

export function useFileFinder(
  client: ProjectsClient,
  projectId: string,
  rawQuery: string,
  timings: FileFinderTimings = {},
): FileFinderState {
  const debounceMs = timings.debounceMs ?? FINDER_DEBOUNCE_MS;
  const pollMs = timings.pollMs ?? FINDER_POLL_MS;
  const query = searchText(rawQuery);
  const [answer, setAnswer] = useState<ProjectFilesAnswer | null>(null);
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [first, setFirst] = useState(true);
  const [showHidden, setShowHidden] = useState(false);
  /** How the read of the words in the box stands, and when it was sent. */
  const read = useRef<{ readonly stands: 'waiting' | 'asked' | 'failed' | 'done'; readonly at: number }>({
    stands: 'waiting',
    at: 0,
  });
  /** The computer is back and no read has been answered since: the first one that is lost is asked once more. */
  const owed = useRef(false);
  /** The next read is the page's own, never a person's: it opens no passkey prompt. */
  const own = useRef(false);

  const askAgain = useCallback(() => {
    owed.current = false;
    own.current = true;
    setTick(value => value + 1);
  }, []);
  useComputerBack(before => {
    const { stands, at } = read.current;
    owed.current = true;
    // Sent before the drop: its answer may never come. One sent since is left to answer.
    if (stands === 'failed' || (stands === 'asked' && at < before)) askAgain();
  });

  // A different project is a different list: nothing of the last one is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `projectId` is the trigger; the body only resets
  useEffect(() => {
    setAnswer(null);
    setAnsweredFor(null);
    setError(null);
    setRescanning(false);
    setRefused(null);
    setFirst(true);
    setShowHidden(false);
  }, [projectId, client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the re-read trigger; the read itself does not use it
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    read.current = { stands: 'waiting', at: 0 };
    const quiet = own.current;
    own.current = false;
    const timer = setTimeout(
      () => {
        read.current = { stands: 'asked', at: Date.now() };
        void findFiles(client, projectId, query, undefined, abort.signal, showHidden, quiet)
          .then(found => {
            if (abort.signal.aborted) return;
            read.current = { stands: 'done', at: 0 };
            owed.current = false;
            setAnswer(found);
            setAnsweredFor(query);
            setError(null);
            setLoading(false);
            setFirst(false);
          })
          .catch((cause: unknown) => {
            if (abort.signal.aborted) return;
            const refusal = isRefusal(cause);
            read.current = { stands: refusal ? 'done' : 'failed', at: 0 };
            if (owed.current && !refusal) {
              askAgain();
              return;
            }
            setError(reasonOf(cause));
            setLoading(false);
            setFirst(false);
          });
      },
      first ? 0 : debounceMs,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [client, projectId, query, tick, debounceMs, first, showHidden, askAgain]);

  const rebuilding = refused === null && (rescanning || answer?.rebuilding === true);
  useEffect(() => {
    if (!rebuilding) return;
    const abort = new AbortController();
    const timer = setInterval(() => {
      void filesStatus(client, projectId, abort.signal)
        .then(status => {
          if (abort.signal.aborted || status.rebuilding) return;
          setRescanning(false);
          setTick(value => value + 1);
        })
        .catch((cause: unknown) => {
          if (abort.signal.aborted) return;
          // SAY SO. A refusal does not pass by itself (the daemon asks `filesystem.configure` again for a folder outside the
          // home, and a per-act confirmation is spent by the Rescan that started the build), so asking again every beat
          // would leave "Updating…" on screen for ever with no word of why: stop, say why, offer Rescan again. Anything else
          // (a busy daemon, a dropped connection) is a hiccup: it is said once and the next beat asks again.
          setError(reasonOf(cause));
          if (isRefusal(cause)) {
            setRescanning(false);
            setRefused(reasonOf(cause));
          }
        });
    }, pollMs);
    return () => {
      clearInterval(timer);
      abort.abort();
    };
  }, [rebuilding, client, projectId, pollMs]);

  const rescan = useCallback(() => {
    setRescanning(true);
    setRefused(null);
    setError(null);
    void rescanFiles(client, projectId)
      .then(status => {
        if (status.rebuilding) return;
        setRescanning(false);
        setTick(value => value + 1);
      })
      .catch((cause: unknown) => {
        setRescanning(false);
        setError(reasonOf(cause));
      });
  }, [client, projectId]);

  return { answer, answeredFor, loading, error, rebuilding, refused, rescan, showHidden, setShowHidden };
}
