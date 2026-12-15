/**
 * The daemon's suggested projects, read once when the page opens and again while a scan is running (about every two
 * seconds, a bounded number of times). A failed read is a state the page words, never a rethrow. The state belongs to the
 * client it was read from: another daemon's answer is never shown under this one's name.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SuggestionsAnswer } from '../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../lib/client.ts';
import {
  dismissSuggestion,
  fetchSuggestions,
  requestSuggestionScan,
  SUGGESTIONS_POLL_LIMIT,
  SUGGESTIONS_POLL_MS,
} from '../lib/suggestions-api.ts';

interface SuggestionsState {
  /** `null` until one read worked. */
  readonly answer: SuggestionsAnswer | null;
  /** Why the last read or write failed, when it did. */
  readonly error: string | null;
  /** Every folder "Not now" was said to on this page and the daemon took, oldest first. Kept whatever a later answer lists. */
  readonly dismissedHere: readonly string[];
}

export interface Suggestions extends SuggestionsState {
  /** Reads again now (after a project was made, so what became one drops out). */
  readonly reload: () => void;
  /** "Look again". */
  readonly rescan: () => void;
  /** "Not now". */
  readonly dismiss: (path: string) => void;
}

export function useSuggestions(client: ProjectsClient): Suggestions {
  const [state, setState] = useState<{ readonly owner: ProjectsClient } & SuggestionsState>({
    owner: client,
    answer: null,
    error: null,
    dismissedHere: [],
  });
  const [round, setRound] = useState(0);
  const polls = useRef(0);
  const current = state.owner === client ? state : { owner: client, answer: null, error: null, dismissedHere: [] };

  // `answered` only lands while the client is still the one on screen.
  const live = useRef(client);
  live.current = client;
  const land = useCallback((from: ProjectsClient, next: Partial<SuggestionsState>) => {
    if (live.current !== from) return;
    setState(previous => ({
      owner: from,
      answer: previous.owner === from ? previous.answer : null,
      dismissedHere: previous.owner === from ? previous.dismissedHere : [],
      error: null,
      ...next,
    }));
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is the reload trigger, not a value the effect reads
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      void fetchSuggestions(client).then(
        answer => {
          if (!alive) return;
          land(client, { answer, error: null });
          if (answer.scanning && polls.current < SUGGESTIONS_POLL_LIMIT) {
            polls.current += 1;
            timer = setTimeout(read, SUGGESTIONS_POLL_MS);
          }
        },
        (cause: unknown) => {
          if (alive) land(client, { error: reasonOf(cause) });
        },
      );
    };
    polls.current = 0;
    read();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, round, land]);

  const reload = useCallback(() => setRound(value => value + 1), []);
  const rescan = useCallback(() => {
    const from = client;
    void requestSuggestionScan(from).then(
      answer => {
        land(from, { answer, error: null });
        setRound(value => value + 1);
      },
      (cause: unknown) => land(from, { error: reasonOf(cause) }),
    );
  }, [client, land]);
  const dismiss = useCallback(
    (path: string) => {
      const from = client;
      void dismissSuggestion(from, path).then(
        answer => {
          if (live.current !== from) return;
          // Only a "Not now" the daemon took is kept here: a refused one leaves the row where it was.
          setState(previous => ({
            owner: from,
            answer,
            error: null,
            dismissedHere: [
              ...(previous.owner === from ? previous.dismissedHere : []).filter(known => known !== path),
              path,
            ],
          }));
        },
        (cause: unknown) => land(from, { error: reasonOf(cause) }),
      );
    },
    [client, land],
  );

  return {
    answer: current.answer,
    error: current.error,
    dismissedHere: current.dismissedHere,
    reload,
    rescan,
    dismiss,
  };
}
