import { Volume2 } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import type { ReadingMark } from '../../contract/index.ts';
import { canPaintRead, paintRead } from './read-highlight.ts';
import { readEnd } from './reading-range.ts';

/**
 * ONE SPOKEN LINE OF A REPLY (`<voice>words</voice>`, `contract/voice-tag.ts`): drawn as a speaker line — a speaker mark, the
 * words, on an accent tint — so a reader can tell at a glance which words were SAID and which were only written. The words
 * are text, never HTML or Markdown. `open` is a line whose closing tag has not arrived: drawn as it grows, marked so, and
 * never spoken (the voice says closed lines only).
 *
 * A line that holds code is drawn from `written`, the block as it was written (`VoicePieces` hands the drawn document in), so
 * the code is shown exactly; the plain `text` is then only what is said, and the voice's place in it is not painted.
 *
 * While the voice is reading THIS line (`mark`, Conversation's `conversation.reading-mark`), the words not said yet are drawn
 * dimmer and the words said at full strength, so a reader knows where the voice is. The text is never rewritten: the said words
 * are a CSS highlight over the same text node (`read-highlight.ts`). With no mark, or a browser with no such API, the line is plain.
 */
export function VoiceLine({
  text,
  open,
  mark = null,
  written,
}: {
  readonly text: string;
  readonly open: boolean;
  readonly mark?: ReadingMark | null;
  readonly written?: ReactNode;
}) {
  const words = useRef<HTMLSpanElement>(null);
  const said = open || written !== undefined ? null : readEnd(text, mark);
  const painted = said !== null && canPaintRead();
  useLayoutEffect(() => {
    if (!painted || said === null || words.current === null) return undefined;
    return paintRead(words.current, said);
  }, [painted, said]);
  if (written !== undefined) {
    return (
      <div className="fy-voice-line" data-fy-voice-line={open ? 'open' : 'closed'}>
        <Volume2 aria-hidden="true" className="fy-voice-line__mark" size={16} />
        <span className="sr-only">Spoken: </span>
        <div className="fy-voice-line__words fy-voice-line__written">{written}</div>
      </div>
    );
  }
  return (
    <p className="fy-voice-line" data-fy-voice-line={open ? 'open' : 'closed'}>
      <Volume2 aria-hidden="true" className="fy-voice-line__mark" size={16} />
      <span className="sr-only">Spoken: </span>
      <span className="fy-voice-line__words" data-fy-reading={painted ? 'on' : undefined} ref={words}>
        {text}
      </span>
    </p>
  );
}
