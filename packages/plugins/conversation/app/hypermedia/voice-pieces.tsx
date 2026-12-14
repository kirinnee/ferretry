import { type ComponentType, useMemo } from 'react';
import { splitVoice } from '../../contract/voice-tag.ts';
import { useReadingMark } from './use-reading-mark.ts';
import { VoiceLine } from './voice-line.tsx';

interface PieceProps {
  readonly text: string;
  readonly className?: string;
  readonly arriving?: boolean;
}

/**
 * A MESSAGE CUT AT ITS SPOKEN LINES. `<voice>…</voice>` (`contract/voice-tag.ts`) divides the message into stretches of prose,
 * each drawn by `Document` (the hypermedia reader), and the lines said aloud, each a `VoiceLine`. A message with no spoken line
 * is ONE `Document`, exactly as before. The pieces keep their offset in the message as their key, so a message growing in place updates what
 * is drawn rather than remounting it; only the last stretch can still be arriving.
 *
 * THE SPOKEN LINES ARE DRAWN AT THE BOTTOM of the message, after all its prose, in the order they were said: the written answer
 * comes first and what was spoken sits below it (owner decision 2026-12-12). The prose keeps its own order.
 *
 * A block with no closing tag is an open speaker line while the message arrives (drawn as it grows, never spoken); a finished message
 * draws it as the spoken line it was meant to be. A raw `<voice>` tag is never drawn. A block that holds a code block is ALSO drawn
 * as written (markdown, code included): the speaker line has only the words that are said, so code would otherwise be lost.
 */
export function VoicePieces({
  text,
  className,
  arriving = false,
  Document,
}: PieceProps & { readonly Document: ComponentType<PieceProps> }) {
  const pieces = useMemo(
    () => (text.includes('<voice>') ? splitVoice(text, { final: !arriving }) : null),
    [text, arriving],
  );
  const mark = useReadingMark();
  const own = className === undefined ? {} : { className };
  // A message with no `<voice>` is ONE Document. One that has the tag is drawn from its parsed pieces even when none holds a
  // spoken word yet (an opener alone, an empty block): the tag itself is never drawn, not even for the moment before words arrive.
  if (pieces === null) return <Document arriving={arriving} text={text} {...own} />;
  const lines = pieces.flatMap(piece => (piece.kind === 'voice' ? [piece] : []));
  return (
    <>
      {pieces.map((piece, index) => {
        // A block that holds code is also drawn as it was written, in place, so its code is never lost; the speaker line says the words.
        if (piece.kind === 'voice') {
          return piece.written === undefined ? null : (
            <Document
              arriving={arriving && index === pieces.length - 1}
              key={piece.start}
              text={piece.written}
              {...own}
            />
          );
        }
        return (
          <Document arriving={arriving && index === pieces.length - 1} key={piece.start} text={piece.text} {...own} />
        );
      })}
      {lines.map(line => (
        <VoiceLine key={line.start} mark={mark} open={line.open} text={line.text} />
      ))}
    </>
  );
}
