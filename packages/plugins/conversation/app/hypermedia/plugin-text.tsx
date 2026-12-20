import { ProcessedText, useHasProcessors, useSeenOnScreen, useViewPlace } from '@ferretry/app';
import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import type { Document } from 'durian-hypermedia';
import { useMemo } from 'react';
import { type Inline, mapProseRuns } from './with-references.ts';

/** The inline name a run of prose is registered under while a plugin may change how it is drawn. */
const PLUGIN_TEXT_INLINE = 'fy-plugin-text';

/**
 * ONE RUN OF PROSE THAT A PLUGIN MAY CHANGE ON SCREEN: the words as written, until a plugin of this machine has answered, then what
 * it made of them with the app's own "(plugin)" mark beside (`ProcessedText`). The original is what the message holds, what Copy
 * copies and what a selection copies; a plugin that is slow, silent or fails leaves these words exactly where they are.
 */
export function PluginRun({ text, data }: { readonly text: string; readonly data?: unknown }) {
  const daemon = useViewPlace()?.daemon;
  const target = (data as { readonly target?: PostProcessingTarget } | undefined)?.target;
  if (target === undefined) return <>{text}</>;
  return (
    <ProcessedText daemon={daemon} target={target} text={text}>
      {text}
    </ProcessedText>
  );
}

/**
 * The document with every run of PROSE made one plugin-text node. Code, a fence, a link's address, every part (an
 * `fy-render` block among them) and a heading are never touched, so none of them is ever handed to a plugin; a run of nothing but
 * whitespace stays as it is. Pure: the input is not changed. Only a finished message on screen is read this way (`HypermediaDocument`).
 */
export function withPluginText(doc: Document, target: PostProcessingTarget): Document {
  return mapProseRuns(
    doc,
    run => {
      const text = run.map(node => node.v ?? '').join('');
      if (text.trim() === '') return run;
      const made: Inline = { t: 'ref', name: PLUGIN_TEXT_INLINE, text, data: { target } };
      return [made];
    },
    false,
  );
}

/**
 * A plugin changes only a FINISHED text that has been on screen (never one still arriving, never a row nobody has reached):
 * until then the document is exactly what it was, so there is nothing to lay out twice. `ref` goes on the message's box;
 * `state` says whether its prose is `waiting` for the row to be seen or `offered` to plugins (absent: not offered at all).
 */
export function usePluginProse<Read extends { readonly doc: Document }>(
  read: Read | null,
  target: PostProcessingTarget | undefined,
  arriving: boolean,
) {
  const daemon = useViewPlace()?.daemon;
  const offered = useHasProcessors(daemon, target ?? 'ferret-message');
  const processed = target !== undefined && !arriving && offered;
  const [ref, seen] = useSeenOnScreen(processed);
  const shown = processed && seen;
  const rich = useMemo(
    () => (shown && target !== undefined && read !== null ? { ...read, doc: withPluginText(read.doc, target) } : read),
    [shown, target, read],
  );
  // `box` goes on the message's box: the ref that sees the row, and the state a test reads.
  const box = { ref, ...(processed ? { 'data-plugin-text': shown ? 'offered' : 'waiting' } : {}) };
  return { rich, box };
}

/** The inline definition of a plugin-changed run of prose (the document's `inlines`). */
export const PLUGIN_TEXT_INLINE_DEF = { name: PLUGIN_TEXT_INLINE, match: /(?!)/u, Component: PluginRun };
