import { MarkdownDiffView } from '@ferretry/app';
import { SPLIT_FROM } from '@ferretry/app/ui';
import { PullFileText } from './pull-file-text.tsx';

/** One side, drawn like a comment of the pull request. */
function Side({ label, text, name }: { readonly label: string; readonly text: string; readonly name: 'old' | 'new' }) {
  return (
    <section aria-label={label} className="min-w-0 overflow-x-auto px-3 py-2" data-rendered-side={name}>
      <h4 className="m-0 pb-1 text-meta font-normal text-faint">{label}</h4>
      <PullFileText text={text} />
    </section>
  );
}

/**
 * Before beside After, each drawn like a comment of the pull request, marking nothing. It is what stands where this machine may not draw
 * Durian's diff viewer, and for a file over its limit.
 */
function BeforeAfter({
  oldText,
  newText,
  split,
}: {
  readonly oldText: string | undefined;
  readonly newText: string | undefined;
  readonly split: boolean;
}) {
  const before = oldText === undefined ? null : <Side label="Before" name="old" text={oldText} />;
  const after = newText === undefined ? null : <Side label="After" name="new" text={newText} />;
  const beside = split && before !== null && after !== null;
  return (
    <div
      className={beside ? 'grid grid-cols-2 divide-x divide-border-soft' : 'grid divide-y divide-border-soft'}
      data-rendered-diff={beside ? 'split' : 'stacked'}
    >
      {before}
      {after}
    </div>
  );
}

/**
 * THE SEAM FOR A RENDERED DIFF. Its whole input is the old text, the new text, the layout somebody chose and the width it has to draw in;
 * its whole output is the picture. `undefined` is a side that does not exist (an added file has no old text, a deleted one no new).
 * It is Durian's own diff viewer as it is, with its own frame and controls (`MarkdownDiffView`, provided by Conversation and loaded at the press
 * of Rendered), drawn for a STRANGER's text: every part is drawn, no address is fetched, a link says where it goes. Where it may not
 * draw, each side is drawn on its own. Nothing that calls this knows how it draws.
 */
export function RenderedDiff({
  oldText,
  newText,
  mode,
  width,
}: {
  readonly oldText: string | undefined;
  readonly newText: string | undefined;
  /** Absent: the viewer lays itself out by its own width. */
  readonly mode?: 'unified' | undefined;
  readonly width: number;
}) {
  // The same width as every other diff: below it the two sides stack.
  const split = mode !== 'unified' && width >= SPLIT_FROM;
  return (
    <MarkdownDiffView
      fallback={<BeforeAfter newText={newText} oldText={oldText} split={split} />}
      mode={mode}
      newText={newText}
      oldText={oldText}
      trust="stranger"
    />
  );
}
