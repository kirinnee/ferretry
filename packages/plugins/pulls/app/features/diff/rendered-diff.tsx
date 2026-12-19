import { ProseView } from '@ferretry/app';

/** Below this width the two sides stack (new first); from it they sit side by side. The same line Jaeda's `renderDiff` splits at. */
const SPLIT_FROM_PX = 768;

/** One side drawn as Markdown by the one Durian view the shell provides (`ProseView`); it sanitises and links as every other prose does. */
function Side({ label, text, name }: { readonly label: string; readonly text: string; readonly name: 'old' | 'new' }) {
  return (
    <section aria-label={label} className="min-w-0 overflow-x-auto px-3 py-2" data-rendered-side={name}>
      <h4 className="m-0 pb-1 text-meta font-normal text-faint">{label}</h4>
      <ProseView className="min-w-0 break-words" text={text} />
    </section>
  );
}

/**
 * THE SEAM FOR A RENDERED DIFF. Its whole input is the old text, the new text and the width it has to draw in; its whole
 * output is the picture. `undefined` is a side that does not exist (an added file has no old text, a deleted one no new).
 * Today each side is rendered on its own, old beside new. When the diff engine ships (`durian-markdown/diff`:
 * `diffDocuments(old, new)` then `renderDiff(model, { mode })`, with `blockForLine` / `linesForBlock` for comments),
 * replacing the body of this ONE function is the whole change: nothing that calls it knows how it draws.
 */
export function RenderedDiff({
  oldText,
  newText,
  width,
}: {
  readonly oldText: string | undefined;
  readonly newText: string | undefined;
  readonly width: number;
}) {
  const before = oldText === undefined ? null : <Side label="Before" name="old" text={oldText} />;
  const after = newText === undefined ? null : <Side label="After" name="new" text={newText} />;
  const split = width >= SPLIT_FROM_PX && before !== null && after !== null;
  // Stacked, the new text comes first: it is what the reader came to see.
  return (
    <div
      className={split ? 'grid grid-cols-2 divide-x divide-border-soft' : 'grid divide-y divide-border-soft'}
      data-rendered-diff={split ? 'split' : 'stacked'}
    >
      {split ? before : after}
      {split ? after : before}
    </div>
  );
}
