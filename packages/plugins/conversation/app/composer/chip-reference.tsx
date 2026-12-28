/**
 * A REFERENCE IN A CHIP OVER THE MESSAGE BOX, cut in the middle where the chip is too narrow for it. Of `%pull:octo/demo#7:src/a.ts:10-12` or
 * `@src/deep/a.ts:12` the end says which lines they are, so the file's name and its lines stay in sight and what goes is before them. The end is laid
 * over the cut text, takes no room of its own (so whether it is needed never depends on it) and is not read out: the link says it whole.
 */
import { Markdown, type Reference, type ReferenceSurface } from '@ferretry/app';
import { useLayoutEffect, useRef, useState } from 'react';

/** The end that stays: more than this would leave nothing of the front on a phone. */
const END_CHARS = 26;

/** The file's name and lines of a reference that has them; `''` for one that is short, or drawn by a title of its own. */
export function endOfReference(reference: Reference, raw: string): string {
  if (reference.kind !== 'file' && (reference.kind !== 'pull' || reference.path === undefined)) return '';
  return [...raw.slice(raw.lastIndexOf('/') + 1)].slice(-END_CHARS).join('');
}

export function ChipReference({
  reference,
  raw,
  surface,
}: {
  readonly reference: Reference;
  readonly raw: string;
  readonly surface: ReferenceSurface;
}) {
  const label = useRef<HTMLDivElement | null>(null);
  const [cut, setCut] = useState(false);
  const end = endOfReference(reference, raw);
  useLayoutEffect(() => {
    const at = label.current;
    if (at === null || end === '') return undefined;
    const measure = (): void => setCut(at.scrollWidth > at.clientWidth);
    measure();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    watch?.observe(at);
    return () => watch?.disconnect();
  }, [end]);
  return (
    <div className="group relative min-w-0">
      {/* A div, not a span: the shared renderer emits block content, and a
        paragraph inside an inline element is markup the browser repairs
        by moving it somewhere the reader did not put it. */}
      <div className="mono min-w-0 truncate [&_p]:m-0 [&_p]:inline" ref={label}>
        <Markdown text={raw} {...surface} />
      </div>
      {cut && end !== '' ? (
        <span
          aria-hidden="true"
          // The type of the link beside it. Where even the end is too long for the chip, its own front goes (`justify-end`), never the lines.
          className="mono pointer-events-none absolute inset-y-0 right-0 flex max-w-full items-center justify-end overflow-hidden whitespace-nowrap bg-surface-2 text-fg [font-size:var(--md-font-size)] group-has-[a]:text-accent group-has-[a]:[text-decoration:var(--md-link-decoration)] group-has-[a]:underline-offset-2"
          data-chip-end=""
        >
          …{end}
        </span>
      ) : null}
    </div>
  );
}
