import {
  type ProseProps,
  type ProseTerm,
  type ReferenceFences,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '@ferretry/app';
import { DocumentView, type InlineDef } from 'durian-markdown/react/strict';
import { memo, type ReactNode, useCallback, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import { DIAGRAM_FENCES } from '../render/diagram-door.tsx';
import { PAGE_FENCES } from '../render/page-fences.ts';
import { DrawableFyRenderBodies } from './fy-render-host.tsx';
import { LITERAL_CODE_INLINES } from './literal-code.tsx';
import { readLook, serverLook, subscribeToLook, variantOf } from './look.ts';
import { PENDING_READING_ATTRIBUTE, PLAIN_TEXT_NOTE, PlainFallback, TOO_LARGE_NOTE } from './plain-fallback.tsx';
import { HYPERMEDIA_COMPONENT_BLOCKS, HYPERMEDIA_PART_SLOTS, HYPERMEDIA_PARTS } from './parts.tsx';
import { usePartLinks } from './part-links.ts';
import { PLUGIN_TEXT_INLINE_DEF, usePluginProse } from './plugin-text.tsx';
import { proseWords } from './prose-words.ts';
import { ReferenceChip } from './reference-chip.tsx';
import { ReferenceProofProvider } from './reference-proof.tsx';
import { useFileLinks } from './use-file-links.ts';
import { useDurianReading, useWarmedDurianReader } from './use-durian-reading.ts';
import { useWideTables } from './use-wide-tables.ts';
import { fileUrlPolicy, hypermediaUrlPolicy } from './url-policy.ts';
import { withMergeCards } from './with-merge-cards.ts';
import { REFERENCE_INLINE } from './with-references.ts';
import { VoicePieces } from './voice-pieces.tsx';
import { withIdPrefix } from './with-id-prefix.ts';

/**
 * AN ASSISTANT MESSAGE, READ AS DURIAN HYPERMEDIA: Markdown plus fenced parts (` ```terminal `, tabs, charts…), with
 * Ferretry's references on top. The whole message goes through ONE parse; our reference grammar then reads its prose
 * (`withReferences`), and every reference is proved at paint through the shell's reference surface (`ReferenceChip`), so
 * a token is a link only where this ferret can prove it and open it.
 *
 *  - NO FRONT MATTER, NO BANNER. A message that starts with `---` is Markdown the reader sees: a banner would look like
 *    the app's own chrome, and a leading YAML block would be eaten.
 *  - ONE ID PER MESSAGE. Heading ids carry a prefix made for this message, so two messages with the same heading never
 *    share a DOM id (and a `#anchor` link in a message reaches its own heading).
 *  - A PART DRAWN ONLY IF WE NAME IT. Only the parts in `HYPERMEDIA_PARTS` (`parts.tsx`) have a component here, each
 *    under our policy (an animation draws, a mermaid diagram goes to our sandbox renderer, `codewalk` is the plain text an
 *    LLM reads for it, and a ```chart is held as code: its formulas are unbounded work, `held-chart.tsx`), so a part we have not reviewed shows its content and runs nothing.
 *  - AUTHOR TEXT STAYS VISIBLE. A `:::llm` text is always shown, collapsed under "LLM-only text" beside the part it
 *    belongs to, and a `:::human` segment draws its body even with `llm=none` (`llm-text.tsx`, decision C7).
 *  - LINKS go through our URL policy (never an image, an app route or a reference envelope) and open through the
 *    shell's one outside link; code carries our colours and references (`slots.tsx`).
 *  - THE PARSE IS NOT ON THIS THREAD (r12 H11), for a Work text as for the chat: no text is read on the page. Durian reads the message in a worker (`durian-reader.ts`, `durian-worker.ts`);
 *    a parse that takes longer than its budget is ended and the message is shown as the plain text it is, with a note.
 *    Until the document arrives the plain text is drawn, so a message is readable at once. Over the author's cap a message
 *    is also plain text, never Durian's "too big" error.
 *
 * Streaming: a message grows one parse at a time; `DocumentView` keys its blocks by position and every component below
 * is module-level, so what is already drawn is updated in place, never remounted. The last document stays drawn while the
 * next one is awaited.
 *
 * The theme is the app's own look, always passed (`look.ts`): the mode, because Durian's stylesheet goes dark on the system
 * setting unless told otherwise and our root says `data-mode`, not `data-theme`; and the style's shape and header, which
 * `dh-theme.css` cannot branch on. Colours, type and corners follow the palette and style by CSS alone.
 */

/**
 * Our inlines: the chip that draws a proved reference (Durian reads only its `Component`; it never tokenises one), and the
 * code span that keeps its literal bytes (`literal-code.tsx`, which the parser is given too).
 */
const INLINES: readonly InlineDef[] = [
  { name: REFERENCE_INLINE, match: /(?!)/u, Component: ReferenceChip },
  PLUGIN_TEXT_INLINE_DEF,
  ...LITERAL_CODE_INLINES,
];

/**
 * What Conversation hands the shell as `shell.prose`: this, for a surface that is not the chat's (the agenda). A plain
 * function, because the shell calls it as a view; `copyable` and `demoteHeadings` are Markdown's and a part has its own
 * copy, so they are not read. Headings are the surface's to restyle (`.dh-doc h1…h6`), as the agenda card does.
 */
export function ProvidedProse({ postProcessing, illustrations, ...own }: ProseProps) {
  // A Work view is entered: the worker that reads its text is started now, if it is not already (the app also does at idle).
  useWarmedDurianReader();
  const fences = illustrations === 'diagrams' ? DIAGRAM_FENCES : illustrations === true ? PAGE_FENCES : undefined;
  // Asked FIRST: a stranger's text is lent the door for diagrams or none, never a page's. Its `<voice>` is the text it is: nothing is cut out of it as
  // a spoken line, and no plugin is handed it.
  if (own.strangers !== undefined)
    return (
      <PageDoor fences={fences === DIAGRAM_FENCES ? fences : undefined}>{<HypermediaDocument {...own} />}</PageDoor>
    );
  const prose = <HypermediaProse {...own} {...(postProcessing === undefined ? {} : { plugins: postProcessing })} />;
  return <PageDoor fences={fences}>{prose}</PageDoor>;
}

/** A page that asked to draw illustrations is lent a narrower door, on top of the surface it already has (never the chat's door). */
function PageDoor({
  fences,
  children,
}: {
  readonly fences: ReferenceFences | undefined;
  readonly children: ReactNode;
}) {
  const surface = useReferenceSurface();
  const lent = useMemo(() => (fences === undefined ? surface : { ...surface, fences }), [surface, fences]);
  return <ReferenceSurfaceProvider surface={lent}>{children}</ReferenceSurfaceProvider>;
}

export interface HypermediaProseProps {
  readonly text: string;
  readonly className?: string;
  /**
   * The text is the tail of a message still streaming in (the live session's last row). A fence closed only by the
   * text's last line is then still open, so a partial body never draws (`settleFences`). Absent or false: a final message.
   */
  readonly arriving?: boolean;
  /**
   * The words the reader can ask about: the first use of each in every section is dotted, and a tap shows what it means
   * (`prose-words.ts`). Absent: none. Equal words are the same list, so a refresh that hands them in a new array redraws nothing.
   */
  readonly terms?: readonly ProseTerm[];
  /** The kind of text (`ferret-message`, `agenda-text`) whose PROSE plugins may change on screen (`plugin-text.tsx`). Absent: never. */
  readonly plugins?: ProseProps['postProcessing'];
  /**
   * The text is a FILE's, named by this key (`file:<path>`, `:masked` added for a masked file): it is read without the pre-parse limits, a file over
   * the author's cap says why it is plain, and a rewrite of the SAME key keeps its last drawing until the new one is read (never another key's).
   */
  readonly fileKey?: string;
  /** The text is of strangers (see `ProseProps`): what stands for it until it is read, and when it cannot be. */
  readonly strangers?: ProseProps['strangers'];
  /** A ferret's own words: `%merge:owner/repo#7` alone in a paragraph is a card (`with-merge-cards.ts`). Not while the text is still arriving. */
  readonly mergeCards?: boolean;
}

const HypermediaDocument = memo(function HypermediaDocument({
  text,
  className,
  arriving = false,
  terms,
  plugins,
  fileKey,
  strangers,
  mergeCards = false,
}: HypermediaProseProps) {
  const { mode, shape, header } = useSyncExternalStore(subscribeToLook, readLook, serverLook);
  // The message is read in the Durian worker, never on this thread (`durian-reader.ts`): its plain text is drawn until the
  // document arrives, and stays drawn, with a note, when the parse was too slow or failed.
  const words = useMemo(() => proseWords(terms), [terms]);
  const reading = useDurianReading(text, arriving, fileKey, words);
  // ONE ID PER MESSAGE: the document is kept by text, so its ids carry a prefix made of the text; each message on screen puts its
  // own in place (`useId` is unique per mounted message and stable across its re-renders; keep only what an id may hold).
  const idPrefix = `dh-${useId().replace(/[^\w-]/gu, '')}-`;
  const read = useMemo(
    () =>
      reading.kind === 'rich'
        ? { drawable: reading.read.drawable, doc: withIdPrefix(reading.read.doc, reading.prefix, idPrefix) }
        : null,
    [reading, idPrefix],
  );
  // Before any plugin changes a word: no plugin's text makes a card. A token still being written would name another pull request.
  const cards = mergeCards && !arriving && strangers === undefined && fileKey === undefined;
  const carded = useMemo(
    () => (cards && read !== null ? { ...read, doc: withMergeCards(read.doc) } : read),
    [cards, read],
  );
  const { rich, box, line } = usePluginProse(carded, plugins, arriving);
  const message = useRef<HTMLDivElement | null>(null);
  useWideTables(message, rich?.doc);
  // One box, two that need it: the plugins' "seen on screen", and the tables.
  const { ref: seenRef } = box;
  const messageRef = useCallback(
    (element: HTMLDivElement | null) => {
      message.current = element;
      seenRef(element);
    },
    [seenRef],
  );
  // The reading of a link inside a file comes only for a file's text, a moment after the file is drawn.
  const fileLinks = useFileLinks(fileKey !== undefined);
  const onPartLink = usePartLinks();
  return (
    <ReferenceProofProvider text={text} fileBase={fileLinks?.fileKeyPath(fileKey) ?? null} fileLinks={fileLinks}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only hears the clicks of real links inside it */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a link's Enter is a click */}
      <div
        onClick={onPartLink}
        className={`fy-hm min-w-0 max-w-full ${className ?? ''}`}
        data-fy-hypermedia=""
        {...box}
        ref={messageRef}
        data-hm-header={header}
        {...(reading.kind === 'pending' ? { [PENDING_READING_ATTRIBUTE]: '' } : {})}
      >
        {rich !== null ? (
          <DrawableFyRenderBodies value={rich.drawable}>
            <DocumentView
              blocks={HYPERMEDIA_COMPONENT_BLOCKS}
              components={HYPERMEDIA_PARTS}
              doc={rich.doc}
              history={false}
              inlines={INLINES}
              slots={HYPERMEDIA_PART_SLOTS}
              theme={mode}
              urlPolicy={fileKey === undefined ? hypermediaUrlPolicy : fileUrlPolicy}
              variant={variantOf(shape)}
            />
          </DrawableFyRenderBodies>
        ) : strangers !== undefined ? (
          strangers.standIn
        ) : (
          // Until the document arrives, and for good when it cannot: the text as it is. The note is for a message that was NOT
          // read (too slow, failed, over a pre-parse limit, no worker); one over the author's cap is text without it, as before.
          <PlainFallback
            awaited={reading.kind === 'pending'}
            noted={reading.kind === 'plain' && (reading.reason !== 'capped' || fileKey !== undefined)}
            words={reading.kind === 'plain' && reading.reason === 'capped' ? TOO_LARGE_NOTE : PLAIN_TEXT_NOTE}
            reason={reading.kind === 'plain' ? reading.reason : ''}
            text={text}
          />
        )}
        {line}
      </div>
    </ReferenceProofProvider>
  );
});

/**
 * A MESSAGE, WITH ITS SPOKEN LINES DRAWN AS SPEAKER LINES (`voice-pieces.tsx`): one document, as above, unless the message
 * holds a `<voice>` line.
 */
export const HypermediaProse = memo(function HypermediaProse(props: HypermediaProseProps) {
  return <VoicePieces {...props} Document={HypermediaDocument} />;
});
