/**
 * THE TITLE OF A DOCUMENT, ON THE LINE OF ITS VERSION: one line, never cut with dots. Too long for its place it runs to its end and back, as the title
 * of an agenda item does; a reader who asked for no motion scrolls it by hand. In a narrow view there is no room to run: a title that does not
 * fit gives way there (`work-detail.css`), for the page around it says the title already.
 */
import { marqueeOf } from '@ferretry/app/ui';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';

export function RunningTitle({ title }: { readonly title: string }): ReactNode {
  const box = useRef<HTMLHeadingElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const [run, setRun] = useState<{ readonly distance: number; readonly seconds: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new width: it is measured again
  useEffect(() => {
    const outer = box.current;
    const inner = words.current;
    if (outer === null || inner === null) return undefined;
    const measure = (): void => {
      const next = marqueeOf(inner.scrollWidth, outer.clientWidth);
      setRun(now => (now?.distance === next?.distance && now?.seconds === next?.seconds ? now : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    // Its words change their width too, when the font arrives.
    const watch = new ResizeObserver(measure);
    watch.observe(outer);
    watch.observe(inner);
    return () => watch.disconnect();
  }, [title]);
  const style =
    run === null
      ? undefined
      : ({ '--fy-run-distance': `${run.distance}px`, '--fy-run-seconds': `${run.seconds}s` } as CSSProperties);
  return (
    <h2 className="fy-work-doc__title" data-runs={run === null ? undefined : ''} ref={box} style={style}>
      <span className="fy-work-doc__title-words" ref={words}>
        {title}
      </span>
    </h2>
  );
}
