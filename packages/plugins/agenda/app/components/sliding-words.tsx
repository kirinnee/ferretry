import { marqueeOf } from '@ferretry/app/ui';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

/** Words on ONE line: when the words are wider than their box they slide to the end and back (paused while held, hovered or focused), and a reader who asked for no motion has them whole and scrolls them by hand. Never cut with dots. */
export function SlidingWords({ title }: { readonly title: string }) {
  const box = useRef<HTMLSpanElement | null>(null);
  const text = useRef<HTMLSpanElement | null>(null);
  const [slide, setSlide] = useState<{ readonly distance: number; readonly seconds: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new width: it is measured again
  useEffect(() => {
    const outer = box.current;
    const inner = text.current;
    if (outer === null || inner === null) return undefined;
    const measure = (): void => {
      const next = marqueeOf(inner.scrollWidth, outer.clientWidth);
      setSlide(previous =>
        previous?.distance === next?.distance && previous?.seconds === next?.seconds ? previous : next,
      );
    };
    measure();
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    let live = true;
    void fonts?.ready.then(
      () => (live ? measure() : undefined),
      () => undefined,
    );
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(outer);
    return () => {
      live = false;
      watch?.disconnect();
    };
  }, [title]);
  const style =
    slide === null
      ? undefined
      : ({ '--fy-slide-distance': `${slide.distance}px`, '--fy-slide-seconds': `${slide.seconds}s` } as CSSProperties);
  return (
    <span className="fy-ask-head__words" data-slides={slide === null ? undefined : ''} ref={box} style={style}>
      <span className="fy-ask-head__text" ref={text}>
        {title}
      </span>
    </span>
  );
}
