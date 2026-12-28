/**
 * WHAT A PAGE DRAWS WHERE ITS OWN FILE WAITS FOR THE PERSON: the one line (`HeldDecideLine`) while the machine holds the file, and nothing
 * otherwise. It goes by itself after the answer, whoever gave it and on whichever device, so a page keeps no state of it and reads nothing.
 */
import { useHeldFile } from '../shell/held-files.ts';
import { openRequest } from '../shell/request-kinds.ts';
import { useViewPlace } from '../shell/view-place.tsx';
import { HeldDecideLine } from './held-decide-line.tsx';

/** Said on a device that may not answer it: the machine would refuse the press, so there is none. */
export const HELD_ELSEWHERE_WORDS = 'Waiting for an OK';

export function WaitsForYourOk({
  daemon,
  file,
}: {
  /** The machine the page is about (`daemonOfClient(client)`); without one nothing is known, so nothing is drawn. */
  readonly daemon: string | undefined;
  /** The file the page saves into, as the machine names it (`browsers.yaml`). */
  readonly file: string;
}) {
  const ask = useHeldFile(daemon, file);
  const refused = useViewPlace()?.authorityOf('POST /v1/config/confirm').kind === 'refused';
  if (daemon === undefined || ask === undefined) return null;
  return refused ? (
    <HeldDecideLine words={HELD_ELSEWHERE_WORDS} />
  ) : (
    <HeldDecideLine onDecide={() => openRequest({ daemon, ask })} />
  );
}
