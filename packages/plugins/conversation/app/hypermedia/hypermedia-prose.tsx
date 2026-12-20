import { type ProseProps, type ProseTerm, useHasProcessors, useSeenOnScreen, useViewPlace } from '@ferretry/app';
import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import { DocumentView, type InlineDef } from 'durian-hypermedia/react/strict';
import { memo, useId, useMemo, useSyncExternalStore } from 'react';
import { DrawableFyRenderBodies } from './fy-render-host.tsx';
import { useGlossaryDocument } from './glossary-term.tsx';
import { LITERAL_CODE_INLINES } from './literal-code.tsx';
import { readLook, serverLook, subscribeToLook, variantOf } from './look.ts';
import { PENDING_READING_ATTRIBUTE, PlainFallback } from './plain-fallback.tsx';
import { HYPERMEDIA_COMPONENT_BLOCKS, HYPERMEDIA_PART_SLOTS, HYPERMEDIA_PARTS } from './parts.tsx';
import { PLUGIN_TEXT_INLINE, PluginRun, withPluginText } from './plugin-text.tsx';
import { ReferenceChip } from './reference-chip.tsx';
import { ReferenceProofProvider } from './reference-proof.tsx';
import { useDurianReading, useWarmedDurianReader } from './use-durian-reading.ts';
import { hypermediaUrlPolicy } from './url-policy.ts';
import { REFERENCE_INLINE } from './with-references.ts';
import { VoicePieces } from './voice-pieces.tsx';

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
  { name: PLUGIN_TEXT_INLINE, match: /(?!)/u, Component: PluginRun },
  ...LITERAL_CODE_INLINES,
];

/**
 * What Conversation hands the shell as `shell.prose`: this, for a surface that is not the chat's (the agenda). A plain
 * function, because the shell calls it as a view; `copyable` and `demoteHeadings` are Markdown's and a part has its own
 * copy, so they are not read. Headings are the surface's to restyle (`.dh-doc h1…h6`), as the agenda card does.
 */
export function ProvidedProse({ text, className, terms, postProcessing }: ProseProps) {
  // A Work view is entered: the worker that reads its text is started now, if it is not already (the app also does at idle).
  useWarmedDurianReader();
  return (
    <HypermediaProse
      text={text}
      {...(className === undefined ? {} : { className })}
      {...(terms === undefined ? {} : { terms })}
      {...(postProcessing === undefined ? {} : { plugins: postProcessing })}
    />
  );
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
   * The glossary of the task this text belongs to: each use of a term in its prose is drawn as a term the reader can ask about
   * (`glossary-term.tsx`). Absent: none. Equal terms are the same glossary, so a task refresh never redraws them.
   */
  readonly terms?: readonly ProseTerm[];
  /**
   * Plugins of this machine may change how the PROSE of this text is drawn (its words, never code, links' addresses or a part).
   * Names the kind of text this is (`ferret-message`, `agenda-text`); set only by a surface that knows its text is a finished
   * message or a description. Absent: never.
   */
  readonly plugins?: PostProcessingTarget;
}

const HypermediaDocument = memo(function HypermediaDocument({
  text,
  className,
  arriving = false,
  terms,
  plugins,
}: HypermediaProseProps) {
  const { mode, shape, header } = useSyncExternalStore(subscribeToLook, readLook, serverLook);
  // The message is read in the Durian worker, never on this thread (`durian-reader.ts`): its plain text is drawn until the
  // document arrives, and stays drawn, with a note, when the parse was too slow or failed.
  const reading = useDurianReading(text, arriving);
  // ONE ID PER MESSAGE: the document is kept by text, so its ids carry a prefix made of the text; each message on screen puts its
  // own in place (`useId` is unique per mounted message and stable across its re-renders; keep only what an id may hold).
  const idPrefix = `dh-${useId().replace(/[^\w-]/gu, '')}-`;
  const { inlines, rich: read } = useGlossaryDocument(reading, idPrefix, terms, INLINES);
  // A plugin changes only a FINISHED text that has been on screen (never one still arriving, never a row nobody has reached):
  // until then the document is exactly what it was, so there is nothing to lay out twice.
  const daemon = useViewPlace()?.daemon;
  const offered = useHasProcessors(daemon, plugins ?? 'ferret-message');
  const processed = plugins !== undefined && !arriving && offered;
  const [seenRef, seen] = useSeenOnScreen(processed);
  const shown = processed && seen;
  const rich = useMemo(
    () =>
      shown && plugins !== undefined && read !== null ? { ...read, doc: withPluginText(read.doc, plugins) } : read,
    [shown, plugins, read],
  );
  return (
    <ReferenceProofProvider text={text}>
      <div
        className={`fy-hm min-w-0 max-w-full ${className ?? ''}`}
        data-fy-hypermedia=""
        {...(processed ? { 'data-plugin-text': shown ? 'offered' : 'waiting' } : {})}
        ref={seenRef}
        data-hm-header={header}
        {...(reading.kind === 'pending' ? { [PENDING_READING_ATTRIBUTE]: '' } : {})}
      >
        {rich !== null ? (
          <DrawableFyRenderBodies value={rich.drawable}>
            <DocumentView
              blocks={HYPERMEDIA_COMPONENT_BLOCKS}
              components={HYPERMEDIA_PARTS}
              doc={rich.doc}
              inlines={inlines}
              slots={HYPERMEDIA_PART_SLOTS}
              theme={mode}
              urlPolicy={hypermediaUrlPolicy}
              variant={variantOf(shape)}
            />
          </DrawableFyRenderBodies>
        ) : (
          // Until the document arrives, and for good when it cannot: the text as it is. The note is for a message that was NOT
          // read (too slow, failed, over a pre-parse limit, no worker); one over the author's cap is text without it, as before.
          <PlainFallback
            noted={reading.kind === 'plain' && reading.reason !== 'capped'}
            reason={reading.kind === 'plain' ? reading.reason : ''}
            text={text}
          />
        )}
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
