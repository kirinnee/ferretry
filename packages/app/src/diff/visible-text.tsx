import { saidUnseen } from '@ferretry/std';
import { Fragment, type ReactNode } from 'react';

/**
 * WHAT NOBODY SEES IS SAID. Characters that draw nothing or change how text is laid out are how a line is made to read differently from what
 * it says, so each is drawn as a named chip, never passed on. Which ones they are is `saidUnseen`'s one list (a joined emoji and a script whose
 * letters need a joiner keep theirs).
 */
/** Stands round each label in the marked text. It is one of those characters itself, so none of the text's own is left there. */
const EDGE = '\u0000';
/** Most lines hold nothing else: they are not looked at sign by sign. */
const PLAIN = /^[\t\n\r\x20-\x7e]*$/u;

/** Whether `text` holds any character that is drawn as a chip. */
export const hasControls = (text: string): boolean => !PLAIN.test(text) && saidUnseen(text, () => EDGE).includes(EDGE);

/** The label of one control character: `U+202E`. */
const controlLabel = (char: string): string =>
  `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

export type TextPart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'control'; readonly label: string };

/**
 * Chips drawn for one string. A string of 65,536 control characters would otherwise be 65,536 spans: past this many the
 * rest are named by ONE chip that counts them (still visible, still never passed on), so the DOM stays bounded.
 */
const MAX_CHIPS = 100;

/** `text` cut into the runs between its control characters and the controls themselves; one run when it has none. */
function textParts(text: string): readonly TextPart[] {
  if (PLAIN.test(text)) return [{ kind: 'text', text }];
  // Runs of text at the even places, labels at the odd ones.
  const cut = saidUnseen(text, sign => `${EDGE}${controlLabel(sign)}${EDGE}`).split(EDGE);
  const controls = (cut.length - 1) / 2;
  const parts: TextPart[] = [];
  for (const [place, said] of cut.entries()) {
    if (place % 2 === 0) {
      if (said !== '' || cut.length === 1) parts.push({ kind: 'text', text: said });
      continue;
    }
    const position = (place - 1) / 2;
    if (position < MAX_CHIPS) parts.push({ kind: 'control', label: said });
    else if (position === MAX_CHIPS) parts.push({ kind: 'control', label: `${String(controls - MAX_CHIPS)} more` });
  }
  return parts;
}

/** `text` with each control character written out in place, for a reader that takes a text and not parts: the same marks, the same bound. */
export function writtenOut(text: string): string {
  return textParts(text)
    .map(part => (part.kind === 'text' ? part.text : `⟨${part.label}⟩`))
    .join('');
}

/** The marker drawn in place of a control character. Plain text inside: nothing here is markup. */
function ControlChip({ label }: { readonly label: string }) {
  return (
    <span
      className="mx-px rounded-sm bg-warn-bg px-0.5 text-meta text-warn"
      data-diff-control={label}
      title={
        label.startsWith('U+')
          ? `A hidden control character (${label}) is in this text`
          : `${label} hidden control characters are in this text`
      }
    >
      {`<${label}>`}
    </span>
  );
}

/** Text from a stranger with its control characters made visible; `render` draws each run of ordinary text. */
export function VisibleRuns({
  text,
  render = run => run,
}: {
  readonly text: string;
  readonly render?: (run: string) => ReactNode;
}) {
  return (
    <>
      {textParts(text).map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one string never reorder
        <Fragment key={index}>
          {part.kind === 'control' ? <ControlChip label={part.label} /> : render(part.text)}
        </Fragment>
      ))}
    </>
  );
}

/** As `VisibleRuns`, isolated from the surrounding direction so the text cannot reorder what sits beside it. */
export function VisibleText(props: { readonly text: string; readonly render?: (run: string) => ReactNode }) {
  return (
    <bdi>
      <VisibleRuns {...props} />
    </bdi>
  );
}
