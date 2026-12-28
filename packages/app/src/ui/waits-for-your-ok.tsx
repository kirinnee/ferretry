/**
 * WHAT A PAGE DRAWS WHERE ITS OWN FILE WAITS FOR THE PERSON: the one line (`HeldDecideLine`) while the machine holds the file, and nothing
 * otherwise. It goes by itself after the answer, whoever gave it and on whichever device, so a page keeps no state of it and reads nothing.
 * A page about a whole folder of files draws one line per Request, and each line names its files.
 */
import { useEffect, useMemo, useRef } from 'react';
import { type HeldFiles, useHeldFiles } from '../shell/held-files.ts';
import { openRequest } from '../shell/request-kinds.ts';
import { useViewPlace } from '../shell/view-place.tsx';
import { HELD_DECIDE_WORDS, HeldDecideLine } from './held-decide-line.tsx';

/** Said on a device that may not answer it: the machine would refuse the press, so there is none. */
export const HELD_ELSEWHERE_WORDS = 'Waiting for an OK';

/** The held files the page is about, by the Request that decides them; `undefined` when what waits is not known. */
const byRequest = (held: HeldFiles | undefined, file: string): ReadonlyMap<string, readonly string[]> | undefined => {
  if (held === undefined) return undefined;
  const mine = new Map<string, readonly string[]>();
  for (const [path, ask] of held)
    if (file.endsWith('/') ? path.startsWith(file) : path === file) mine.set(ask, [...(mine.get(ask) ?? []), path]);
  return mine;
};

export function WaitsForYourOk({
  daemon,
  file,
  onAnswered,
}: {
  /** The machine the page is about (`daemonOfClient(client)`); without one nothing is known, so nothing is drawn. */
  readonly daemon: string | undefined;
  /** The file the page saves into, as the machine names it (`browsers.yaml`), or a folder with its slash (`logins/`). */
  readonly file: string;
  /** The machine lists a file no longer (allowed, refused or taken back, here or elsewhere): the page reads its values again. */
  readonly onAnswered?: (() => void) | undefined;
}) {
  const held = useHeldFiles(daemon);
  const mine = useMemo(() => byRequest(held, file), [held, file]);
  const waited = useRef<readonly string[]>([]);
  const answered = useRef(onAnswered);
  answered.current = onAnswered;
  useEffect(() => {
    // Not known (nobody reads the machine now) is no answer: what waited before is still open then.
    if (mine === undefined) return;
    const now = [...mine.values()].flat();
    const gone = waited.current.some(path => !now.includes(path));
    waited.current = now;
    if (gone) answered.current?.();
  }, [mine]);
  const refused = useViewPlace()?.authorityOf('POST /v1/config/confirm').kind === 'refused';
  if (daemon === undefined || mine === undefined) return null;
  const words = refused ? HELD_ELSEWHERE_WORDS : HELD_DECIDE_WORDS;
  return [...mine].map(([ask, paths]) => (
    <HeldDecideLine
      key={ask}
      words={file.endsWith('/') ? `${words}: ${paths.join(', ')}` : words}
      onDecide={refused ? undefined : () => openRequest({ daemon, ask })}
    />
  ));
}
