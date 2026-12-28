/**
 * WHAT A PAGE DRAWS WHERE ITS OWN FILE WAITS FOR THE PERSON: the one line (`HeldDecideLine`) while the machine holds the file, and nothing
 * otherwise. It goes by itself after the answer, whoever gave it and on whichever device, so a page keeps no state of it and reads nothing.
 */
import { useEffect, useRef } from 'react';
import { useHeldFile } from '../shell/held-files.ts';
import { openRequest } from '../shell/request-kinds.ts';
import { useViewPlace } from '../shell/view-place.tsx';
import { HeldDecideLine } from './held-decide-line.tsx';

/** Said on a device that may not answer it: the machine would refuse the press, so there is none. */
export const HELD_ELSEWHERE_WORDS = 'Waiting for an OK';

export function WaitsForYourOk({
  daemon,
  file,
  onAnswered,
}: {
  /** The machine the page is about (`daemonOfClient(client)`); without one nothing is known, so nothing is drawn. */
  readonly daemon: string | undefined;
  /** The file the page saves into, as the machine names it (`browsers.yaml`). */
  readonly file: string;
  /** The machine lists the file no longer (allowed, refused or taken back, here or elsewhere): the page reads its values again. */
  readonly onAnswered?: (() => void) | undefined;
}) {
  const ask = useHeldFile(daemon, file);
  const waits = typeof ask === 'string';
  const decided = ask === null;
  const waited = useRef(false);
  const answered = useRef(onAnswered);
  answered.current = onAnswered;
  useEffect(() => {
    // Not known (nobody reads the machine now) is no answer: what waited before is still open then.
    if (waits) waited.current = true;
    else if (decided && waited.current) {
      waited.current = false;
      answered.current?.();
    }
  }, [waits, decided]);
  const refused = useViewPlace()?.authorityOf('POST /v1/config/confirm').kind === 'refused';
  if (daemon === undefined || ask === undefined || ask === null) return null;
  return refused ? (
    <HeldDecideLine words={HELD_ELSEWHERE_WORDS} />
  ) : (
    <HeldDecideLine onDecide={() => openRequest({ daemon, ask })} />
  );
}
