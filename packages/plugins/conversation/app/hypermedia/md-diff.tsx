import { type MarkdownDiffProps, ReferenceSurfaceProvider } from '@ferretry/app';
import { readConfigText } from '@ferretry/std/yaml';
import { setYamlParser } from 'durian-markdown';
import { diffDocuments } from 'durian-markdown/diff';
import { renderDiff } from 'durian-markdown/diff/view';
import './md-diff.css';
import 'durian-markdown/diff-styles.css';
import { useId, useMemo, useSyncExternalStore } from 'react';
import { DIAGRAM_FENCES } from '../render/diagram-door.tsx';
import { readLook, serverLook, subscribeToLook } from './look.ts';
import { diffOptions, namesOf, overCharacters, viewOptions, withDiagramsDrawn } from './md-diff-options.ts';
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
 * caller's own view stands, with the reason.
 */

/** The package reads YAML (the data of a chart) through a parser its host gives it; ours is the repository's bounded reader. */
function readYaml(text: string): unknown {
  const read = readConfigText(text);
  if (!read.ok) throw new Error(read.errors[0]?.message ?? 'the YAML could not be read');
  return read.read.value;
}

/** The door a diagram is drawn through, the one every text of strangers is lent; nothing else is. Module-level: it must be stable. */
const SURFACE = { fences: DIAGRAM_FENCES };
/**
 * Every link the package draws by itself: a reference's, a heading's, the way to where a block was moved, and the Download of a file at an
 * address: a browser does not save another host's file, it opens it where the link stands, which would be in place of the app. Only a file the
 * page made itself (a `blob:`) is left to the browser, to be saved.
 */
const OWN_LINKS = 'a[href]:not([data-gh-link], [download][href^="blob:"], [download][href^="data:"])';

export default function MarkdownDiff({ oldText, newText, trust, mode, fallback }: MarkdownDiffProps) {
  // Each view has its own names: two changed files on one page must share no id.
  const names = namesOf(useId());
  const { mode: theme } = useSyncExternalStore(subscribeToLook, readLook, serverLook);
  const onClick = usePartLinks(OWN_LINKS);
  // Over the characters limit the package is not called: a long line held the whole page still while it was drawn.
  const long = overCharacters(oldText, newText);
  const model = useMemo(() => {
    if (long !== undefined) return undefined;
    setYamlParser(readYaml);
    return withDiagramsDrawn(diffDocuments(oldText ?? '', newText ?? '', diffOptions(names)));
  }, [oldText, newText, names, long]);
  const drawn = useMemo(
    () => (model === undefined ? null : renderDiff(model, viewOptions({ mode, theme }, names))),
    [model, mode, theme, names],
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
