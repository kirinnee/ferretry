import { type MarkdownDiffProps, ReferenceSurfaceProvider } from '@ferretry/app';
import { readConfigText } from '@ferretry/std/yaml';
import { setYamlParser, UNTRUSTED_LIMITS } from 'durian-markdown';
import { diffDocuments } from 'durian-markdown/diff';
import { renderDiff } from 'durian-markdown/diff/view';
import './md-diff.css';
import 'durian-markdown/diff-styles.css';
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { readLook, serverLook, subscribeToLook } from './look.ts';
import { diffOptions, isLongDiff, namesOf, overCharacters, viewOptions } from './md-diff-options.ts';
import { usePartLinks } from './part-links.ts';

/**
 * DURIAN'S OWN DIFF VIEWER (`durian-markdown/diff`), for the changed Markdown / Durian Markdown file of a pull request and of a
 * ferret's change. Provided to the shell (`ShellProvides.markdownDiff`) and loaded at the press of Rendered, with its own
 * stylesheet (scoped under `.fy-dh12`, `packages/app/scripts/vite-durian-diff.ts`), so it never reaches a chat message.
 *
 * IT IS SHOWN AS IT IS: its code, its styles, its controls, every part it can draw. Nothing of ours stands over it, hides a part of it or draws
 * the change a second way. What it may ask and run is said in `md-diff-options.ts`.
 *
 * What it draws is a REACT TREE (`renderDiff`), never an HTML string: nothing is set as markup. OVER {@link overCharacters} it is not called: the
 * caller's own view stands, with the reason. A long file says that it is being compared before the page stands still for it.
 */

/** The package reads YAML (the data of a chart) through a parser its host gives it; ours is the repository's bounded reader. */
function readYaml(text: string): unknown {
  const read = readConfigText(text);
  if (!read.ok) throw new Error(read.errors[0]?.message ?? 'the YAML could not be read');
  return read.read.value;
}

/** Nothing is lent to what a file holds: no file, no proof, no door. Module-level: it must be stable. */
const SURFACE = {};
/**
 * Every link the package draws by itself: a reference's, a heading's, the way to where a block was moved, and the Download of a file at an
 * address: a browser does not save another host's file, it opens it where the link stands, which would be in place of the app. Only a file the
 * page made itself (a `blob:`) is left to the browser, to be saved.
 */
const OWN_LINKS = 'a[href]:not([data-gh-link], [download][href^="blob:"], [download][href^="data:"])';

/** Whether the page has shown what stands on it. `false` only while `waits` and the first picture is not out yet. */
function usePictureOut(waits: boolean): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (!waits) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The frame is the one that draws the words; what follows it may hold the page.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setOut(true), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [waits]);
  return !waits || out;
}

export default function MarkdownDiff({ oldText, newText, trust, mode, fallback }: MarkdownDiffProps) {
  // Each view has its own names: two changed files on one page must share no id.
  const names = namesOf(useId());
  const { mode: theme } = useSyncExternalStore(subscribeToLook, readLook, serverLook);
  const onClick = usePartLinks(OWN_LINKS);
  // Over the limit the package is not called: it would hold the whole page still while it draws.
  const long = overCharacters(oldText, newText);
  const ready = usePictureOut(long === undefined && isLongDiff(oldText, newText));
  const model = useMemo(() => {
    if (long !== undefined || !ready) return undefined;
    setYamlParser(readYaml);
    return diffDocuments(oldText ?? '', newText ?? '', diffOptions(names, UNTRUSTED_LIMITS));
  }, [oldText, newText, names, long, ready]);
  const drawn = useMemo(
    () => (model === undefined ? null : renderDiff(model, viewOptions({ mode, theme }, names))),
    [model, mode, theme, names],
  );
  if (!ready)
    return (
      // As tall as the empty place it stands in, so the file below does not come near the screen and draw in the same breath.
      <p className="m-0 min-h-48 px-3 py-1 text-meta text-muted" data-md-diff-comparing="" role="status">
        Comparing a long file. This can take some seconds.
      </p>
    );
  if (drawn === null)
    return (
      <div data-md-diff-capped="">
        <p className="m-0 px-3 py-1 text-meta text-muted" role="status">
          This file is too large to compare here ({long}). Open Code to see what changed.
        </p>
        {fallback}
      </div>
    );
  return (
    <ReferenceSurfaceProvider surface={SURFACE}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it listens to the clicks on the links inside, which are the controls */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a link pressed by a key is a click */}
      <div
        className="fy-dh12 min-w-0"
        data-md-diff={trust}
        data-theme={theme}
        // The layout is read once by the package's view: another one chosen over the files is a new view.
        key={mode ?? 'own'}
        onClick={onClick}
      >
        {drawn}
      </div>
    </ReferenceSurfaceProvider>
  );
}
