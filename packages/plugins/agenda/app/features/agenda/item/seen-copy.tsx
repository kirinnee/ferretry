/**
 * THE ITEM'S OWN COPY OF A PLAN, with what its yes waits for: the text stands on the page whole AND its FIRST LINE and its END each stood in sight here
 * (`useWholeSeen`, the app's one rule). Until then the plan's Approve says "See the request" and leads to the first line (`look`). A text that changes
 * (another version, another page, other words) begins anew; the same one read in again does not.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ShownWhole, useWholeSeen } from '../../../shell.ts';

export function SeenCopy({
  version,
  written,
  known = false,
  onSeen,
  onCopy,
  onWhole,
  children,
}: {
  /** Which text this is: the version asked about, the page and its words. */
  readonly version: string;
  readonly written: string;
  /** Whether the yes may stand now (whole and seen), and the way to what was not seen. */
  readonly onCopy: (stands: boolean, look?: () => void) => void;
  /** The copy stands on the page whole, whether or not it was seen. */
  readonly onWhole: (whole: boolean) => void;
  /** This very text (this version) was seen before, on this page: leaving it and coming back asks nothing again; only the way to it goes with the page. */
  readonly known?: boolean;
  /** The text was seen, whole. */
  readonly onSeen?: () => void;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const answers = useRef<HTMLElement>(null);
  const [whole, setWhole] = useState(false);
  const { start, end, seen, look } = useWholeSeen({ box, answers, version, wanted: true, place: 'text' });
  const told = useRef(onCopy);
  told.current = onCopy;
  const stands = known || (whole && seen);
  const noted = useRef(onSeen);
  noted.current = onSeen;
  useEffect(() => {
    if (whole && seen) noted.current?.();
  }, [whole, seen]);
  useEffect(() => {
    told.current(stands, stands ? undefined : look);
  }, [stands, look]);
  // Leaving the page takes back only the way to the text: what was seen stays seen for this version.
  const last = useRef(stands);
  last.current = stands;
  useEffect(() => () => told.current(last.current), []);
  return (
    <div data-plan-copy="" ref={box}>
      <span aria-hidden="true" className="block h-px" data-plan-copy-first="" ref={start} />
      <ShownWhole
        onShown={now => {
          setWhole(now);
          onWhole(now);
        }}
        written={written}
      >
        {children}
      </ShownWhole>
      <span aria-hidden="true" className="block h-px" data-plan-copy-end="" ref={end} />
    </div>
  );
}
