import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import { type ComponentType, type ReactNode, Suspense, useMemo, useSyncExternalStore } from 'react';
import type { Standing } from '../client/inventory.ts';
import { registeredProseProvider } from '../connect/provides.ts';
import { AddressesShown } from '../links/own-pages.tsx';
import {
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '../references/reference-surface.tsx';
import { useOptionalShell } from '../shell/context.tsx';
import { useViewPlace } from '../shell/view-place.tsx';
import { Markdown, type MarkdownProps } from './markdown.tsx';
import { PENDING_PROSE_ATTRIBUTE } from './pending-prose.ts';

const noSubscription = (): (() => void) => () => {};

/**
 * THE MOST TEXT THE SHELL'S OWN MARKDOWN WILL PARSE ON THE PAGE. The stand-in below is parsed on the main thread, and a
 * large text costs seconds there (measured: a 1 MiB file took 36 s to draw under load 49; its parse alone, 14 s), while the
 * Durian view reads the same text in a worker and draws any text over its own cap as plain text. Over this size the stand-in
 * is the text as it is (escaped, wrapped), never parsed, so a large file or a pasted log cannot freeze the page while Durian
 * loads or where it may not draw. Ordinary prose is far under it.
 */
export const STAND_IN_PARSE_LIMIT = 100_000;

/** What a surface hands the prose view: the text, and the few ways a surface may shape how it is drawn. */
export type ProseProps = Pick<MarkdownProps, 'text' | 'className' | 'copyable' | 'demoteHeadings'> & {
  /**
   * The text may be changed on screen by the plugins that asked to post-process this target (`agenda-text`). Absent: never.
   * Only a surface that knows its text is plain description sets it; a question, an option or an answer never does.
   */
  readonly postProcessing?: PostProcessingTarget;
  /**
   * The words of the text's place (a task's glossary): the first use of each in every section is dotted, and a tap says what it means.
   * Only Conversation's Durian view draws them; the shell's own Markdown, which stands in while
   * that view loads or where it may not draw, shows none, and a task's Terms table lists every term either way.
   */
  readonly terms?: readonly ProseTerm[];
  /**
   * The text is a FILE's, named by this key (`file:<path>`, with `:masked` for a masked file): Conversation's view reads it without the
   * pre-parse limits of a chat message, says why a file over the cap is plain, and keeps the last drawing of the SAME key while a rewrite
   * is read (a ferret changing the file does not flash it). Another key starts fresh. Absent: a message or a Work text, as before.
   */
  readonly fileKey?: string;
  /**
   * The text is of STRANGERS (a pull request, an issue): whatever stands around it, no reference in it is proved or opened, no block of it is
   * lent a door but the one for diagrams (`illustrations: 'diagrams'`), no line of it is spoken, and a link says its address beside its words. `standIn` is how the surface draws
   * the text by itself: it stands there while Conversation's view reads the text, where that view may not draw, and for a text it cannot
   * read. It is required, because the shell's own Markdown is made for a ferret's words. A stable element, or the text is drawn again.
   */
  readonly strangers?: { readonly standIn: ReactNode };
  /**
   * The text is a page (a topic or agenda tab, a task's text) that may DRAW what the chat draws: a diagram, a chart, an inline picture.
   * Conversation lends it a narrower door than the chat's (`render/page-fences.ts`); the shell's own Markdown never draws one. Absent: as before, such a block is code.
   * `'diagrams'`: a diagram and a chart alone, for a text that anybody may have written (a file, and a text of `strangers`, which is lent nothing more).
   */
  readonly illustrations?: boolean | 'diagrams';
  /**
   * The text is a ferret's OWN words (its message, its agenda item), so `%merge:owner/repo#7` alone in a paragraph is drawn as a card the person
   * can merge on. Never set for a text that brings somebody else's words: a file, a page, a comment, an answer. Absent: the token is a link.
   */
  readonly mergeCards?: boolean;
};

/** Nothing proved, nothing openable, no fence lent. */
const NOTHING_LENT: ReferenceSurface = {};

/** One word a reader can ask about: how it is written, and what it means. */
export interface ProseTerm {
  readonly term: string;
  /** Its other spellings. Words are matched as written, so a plural is one of them. */
  readonly aliases?: readonly string[];
  readonly meaning: string;
  /** Where the word comes from: a short last line under the meaning. */
  readonly from?: string;
}

/** What Conversation provides as `ShellProvides.prose`: a view of {@link ProseProps}, which may suspend while it loads. */
export type ProseProvision = ComponentType<ProseProps>;

/**
 * THE ONE VIEW OF A FERRET'S TEXT FOR A SURFACE THAT IS NOT CONVERSATION'S (the agenda). How agent-written text is
 * drawn — Durian hypermedia: parts, tabs, charts, our references — is Conversation's to say, and an app half cannot
 * import another's files, so Conversation provides it to the shell (`shell.prose`) and this draws it. While that view
 * loads, or when it may not draw (this machine's daemon has Conversation off or blocked, there is no machine, or this is
 * not a shell), the text is drawn as the shell's own Markdown, references read through the surface this place has: a card never shows nothing, and never shows a part as
 * code that then jumps.
 */
export function ProseView(props: ProseProps) {
  const runtime = useOptionalShell()?.runtime;
  const daemon = useViewPlace()?.daemon;
  // A shell that holds no registry of surfaces (a bare test shell) registers no provider: the Markdown fallback draws.
  const surfaces = runtime?.surfaces;
  const provider = useMemo(() => (surfaces === undefined ? undefined : registeredProseProvider(surfaces)), [surfaces]);
  // Registered is not allowed: Conversation's half is compiled in even where this machine's daemon has turned it off or
  // blocked it, so its view draws only when that machine's standing for it is `allowed`. On a screen with no machine
  // nothing can say it is on, and the shell's own Markdown draws.
  const read = (): Standing['state'] | undefined =>
    runtime === undefined || provider === undefined || daemon === undefined
      ? undefined
      : runtime.standing(daemon, provider.plugin).state;
  const standing = useSyncExternalStore(runtime?.subscribe ?? noSubscription, read, read);
  const Provided = standing === 'allowed' ? provider?.prose : undefined;
  const { strangers } = props;
  const plain = strangers === undefined ? <PlainProse {...props} /> : strangers.standIn;
  const drawn =
    Provided === undefined ? (
      plain
    ) : (
      // While Conversation's view loads the plain text stands in for it, and says so: a Work text holds its box at its last height until it is gone (`WorkProse`).
      <Suspense
        fallback={
          <div {...{ [PENDING_PROSE_ATTRIBUTE]: '' }} style={{ display: 'contents' }}>
            {plain}
          </div>
        }
      >
        <Provided {...props} />
      </Suspense>
    );
  return strangers === undefined ? (
    drawn
  ) : (
    <ReferenceSurfaceProvider surface={NOTHING_LENT}>
      <AddressesShown>{drawn}</AddressesShown>
    </ReferenceSurfaceProvider>
  );
}

function PlainProse({ text, className, copyable, demoteHeadings }: ProseProps) {
  const surface = useReferenceSurface();
  // Text over the limit is shown as it is: an escaped text child, never parsed (see STAND_IN_PARSE_LIMIT).
  if (text.length > STAND_IN_PARSE_LIMIT)
    return (
      <pre className={`md ${className ?? ''}`.trim()} style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
        {text}
      </pre>
    );
  // The plain stand-in (while Conversation's view loads) never goes to a plugin: the text is the original until the view draws.
  return (
    <Markdown text={text} className={className} copyable={copyable} demoteHeadings={demoteHeadings} {...surface} />
  );
}
