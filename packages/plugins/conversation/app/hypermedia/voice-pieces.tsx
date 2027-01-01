import type { ProseProps, ProseTerm } from '@ferretry/app';
import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import { type ComponentType, useMemo } from 'react';
import { splitVoice } from '../../contract/voice-tag.ts';
import { useReadingMark } from './use-reading-mark.ts';
import { VoiceLine } from './voice-line.tsx';

interface PieceProps {
  readonly text: string;
  readonly className?: string;
  readonly arriving?: boolean;
  readonly terms?: readonly ProseTerm[];
  /** Plugins of this machine may change how the prose is drawn (a finished message; see `HypermediaProseProps`). */
  readonly plugins?: PostProcessingTarget;
  /** The text is a file's (see `HypermediaProseProps`). */
  readonly fileKey?: string;
  /** A ferret's own words, which may hold a merge card (see `HypermediaProseProps`); never in a line said aloud. */
  readonly mergeCards?: boolean;
  /** Whose words they are (see `HypermediaProseProps`). */
  readonly by?: ProseProps['by'];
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
 * draws it as the spoken line it was meant to be. A raw `<voice>` tag is never drawn. A block that holds code (a code block or an
 * inline span) is drawn in its speaker line AS WRITTEN (markdown, code exactly as typed): its plain words are only what is said.
 */
export function VoicePieces({
  text,
  className,
  arriving = false,
  terms,
  plugins,
  fileKey,
  mergeCards,
  by,
  Document,
}: PieceProps & { readonly Document: ComponentType<PieceProps> }) {
  const pieces = useMemo(
    () => (text.includes('<voice>') ? splitVoice(text, { final: !arriving }) : null),
    [text, arriving],
  );
  const mark = useReadingMark();
  const own = {
    ...(className === undefined ? {} : { className }),
    ...(terms === undefined ? {} : { terms }),
    ...(plugins === undefined ? {} : { plugins }),
    ...(fileKey === undefined ? {} : { fileKey }),
    ...(by === undefined ? {} : { by }),
  };
  const cards = mergeCards === true ? { mergeCards } : {};
  // A message with no `<voice>` is ONE Document. One that has the tag is drawn from its parsed pieces even when none holds a
  // spoken word yet (an opener alone, an empty block): the tag itself is never drawn, not even for the moment before words arrive.
  if (pieces === null) return <Document arriving={arriving} text={text} {...own} {...cards} />;
  const lines = pieces.flatMap(piece => (piece.kind === 'voice' ? [piece] : []));
  const last = pieces.at(-1);
  return (
    <>
      {pieces.map((piece, index) =>
        piece.kind === 'voice' ? null : (
          <Document
            arriving={arriving && index === pieces.length - 1}
            key={piece.start}
            text={piece.text}
            {...own}
            {...cards}
          />
        ),
      )}
      {lines.map(line => (
        <VoiceLine
          key={line.start}
          mark={mark}
          open={line.open}
          text={line.text}
          // A line that holds code is drawn as it was written, so the code is shown exactly; its plain words are only said.
          written={
            line.written === undefined ? undefined : (
              <Document arriving={arriving && line === last} text={line.written} {...own} />
            )
          }
        />
      ))}
    </>
  );
}
