import { useHasProcessors, useSeenOnScreen, useViewPlace } from '@ferretry/app';
import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import type { Document } from 'durian-hypermedia';
import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { RunData } from './plugin-run.tsx';
import { type Inline, mapProseRuns } from './with-references.ts';

/** The inline name a run of prose is registered under while a plugin may change how it is drawn. */
const PLUGIN_TEXT_INLINE = 'fy-plugin-text';

/**
 * ONE RUN OF PROSE THAT A PLUGIN MAY CHANGE (`plugin-run.tsx`), drawn from a chunk that comes only when a plugin of this machine
 * asked for the text. Until it is here, and for good if it cannot come, the run is its words exactly as written: the same words the
 * message is drawn with today, so nothing moves when the drawing arrives.
 */
type RunModule = typeof import('./plugin-run.tsx');
let loadRun = (): Promise<RunModule> => import('./plugin-run.tsx');
let LazyRun = lazy(() => loadRun());

/** For suites: fetch the drawing from `next` until the returned function gives the real chunk back. */
export const swapRunLoader = (next: () => Promise<RunModule>): (() => void) => {
  loadRun = next;
  LazyRun = lazy(() => loadRun());
  return () => {
    loadRun = () => import('./plugin-run.tsx');
    LazyRun = lazy(() => loadRun());
  };
};

/** Fetches the drawing ahead of the first run, so a message a plugin changed does not wait for it. */
const preloadRun = (): void => {
  void loadRun().catch(() => undefined);
};

class KeepWords extends Component<
  { readonly text: string; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.text : this.props.children;
  }
}

function PluginRun(props: { readonly text: string; readonly data?: unknown }) {
  return (
    <KeepWords text={props.text}>
      <Suspense fallback={props.text}>
        <LazyRun {...props} />
      </Suspense>
    </KeepWords>
  );
}

/** "Changed by notes", "Changed by notes and emoji", "Changed by notes and 2 more". */
function changedByLine(plugins: readonly string[]): string {
  const [first, second] = plugins;
  if (first === undefined) return '';
  if (second === undefined) return `Changed by ${first}`;
  return plugins.length === 2
    ? `Changed by ${first} and ${second}`
    : `Changed by ${first} and ${plugins.length - 1} more`;
}

/**
 * The document with every run of PROSE made one plugin-text node. Code, a fence, a link's address, every part (an
 * `fy-render` block among them) and a heading are never touched, so none of them is ever handed to a plugin; a run of nothing but
 * whitespace stays as it is. Pure: the input is not changed. Only a finished message on screen is read this way (`HypermediaDocument`).
 */
export function withPluginText(
  doc: Document,
  target: PostProcessingTarget,
  report: RunData['report'] = () => undefined,
): Document {
  let run = 0;
  return mapProseRuns(
    doc,
    nodes => {
      const text = nodes.map(node => node.v ?? '').join('');
      if (text.trim() === '') return nodes;
      const data: RunData = { target, run, report };
      run += 1;
      const made: Inline = { t: 'ref', name: PLUGIN_TEXT_INLINE, text, data };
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
  // A plugin wants this text: the drawing is fetched now, while the row is still on its way to the screen.
  useEffect(() => {
    if (processed) preloadRun();
  }, [processed]);
  const shown = processed && seen;
  // Which plugins changed each run of this message: the one "Changed by" line is made from all of them.
  const [changed, setChanged] = useState<ReadonlyMap<number, readonly string[]>>(new Map());
  const report = useCallback((run: number, by: readonly string[] | undefined) => {
    setChanged(known => {
      if (by === undefined ? !known.has(run) : known.get(run)?.join() === by.join()) return known;
      const next = new Map(known);
      if (by === undefined) next.delete(run);
      else next.set(run, by);
      return next;
    });
  }, []);
  const rich = useMemo(
    () =>
      shown && target !== undefined && read !== null
        ? { ...read, doc: withPluginText(read.doc, target, report) }
        : read,
    [shown, target, read, report],
  );
  // `box` goes on the message's box: the ref that sees the row, and the state a test reads.
  const box = { ref, ...(processed ? { 'data-plugin-text': shown ? 'offered' : 'waiting' } : {}) };
  const plugins = [...new Set([...changed.values()].flat())];
  return { rich, box, line: plugins.length === 0 ? null : <ChangedBy plugins={plugins} /> };
}

/**
 * The app's own line under a message whose prose a plugin changed, drawn ONCE for the whole message and never inside a sentence:
 * a screen reader reads it once, a selection does not take it, and nothing is reserved while no plugin has changed anything.
 */
function ChangedBy({ plugins }: { readonly plugins: readonly string[] }): ReactNode {
  return (
    <div className="fy-plugin-changed-by" data-plugin-mark="" title="The original is what is saved and copied.">
      {changedByLine(plugins)}
    </div>
  );
}

/** The inline definition of a plugin-changed run of prose (the document's `inlines`). */
export const PLUGIN_TEXT_INLINE_DEF = { name: PLUGIN_TEXT_INLINE, match: /(?!)/u, Component: PluginRun };
