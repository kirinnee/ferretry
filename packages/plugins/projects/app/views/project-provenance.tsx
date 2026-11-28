/**
 * THE PROVENANCE RAIL — where a registered folder came from, where it IS, and
 * whether Git is attached to it, read as one joined statement instead of three
 * loose lines.
 *
 * A registry row is only useful if a reader can tell two folders apart, and the
 * facts that do that are exactly the ones the daemon durably records: the
 * deliberate act that created the record, the canonical resolved root, when it
 * arrived, and the Git common directory when there is one. Drawing them on a
 * single rail is the point — a cloned checkout and a folder somebody pointed at
 * have the same `name` and the same `path` shape, and the difference between them
 * is provenance.
 *
 * A LONG PATH LOSES ITS MIDDLE, NEVER ITS ENDS. An operator comparing `/work/repo`
 * with `/work/repo-worktrees/feature` needs the tail, which is exactly the part
 * an ellipsis at the end eats, so a long Path or Git folder keeps its start and
 * its last folder and gives up the folders between. The full value is one tap (or
 * Enter / Space) away, is the control's accessible name, and is what a copy
 * writes. A short path is shown as it is, with nothing to press.
 *
 * A MISSING FACT IS OMITTED, NEVER GUESSED. The grouping shape allows a row
 * carrying only a name and a path (a fixture, a folder a reader typed), and
 * "existing folder" is a claim about a deliberate act such a row has no evidence
 * for. No `source` means no chip. Git is the exception and says so in as many
 * words, because "not a Git repository" is a fact worth stating rather than an
 * empty space.
 *
 * The rail itself is decorative and marked so: the `<dl>` is what a screen reader
 * walks, one term per fact.
 */

import { FolderGit2 } from 'lucide-react';
import { type ClipboardEvent, type ReactNode, useState } from 'react';
import type { ProjectInfo } from '../../contract/index.ts';
import { projectSourceLabel } from '../lib/registration-model.ts';

const TERM_CLASS = 'm-0 text-label font-semibold uppercase tracking-label text-faint';
const VALUE_CLASS = 'm-0 min-w-0 break-all text-meta leading-tight text-fg-soft';

/** Longer than this and a path is shortened; at or under it, it is shown whole. */
const SHORTEN_ABOVE = 36;

/**
 * Keeps the first two folders and the last one (two when the last is `.git`, because the repository's name sits
 * beside it), and puts an ellipsis where the rest was. Total: a path with nothing to give up comes back unchanged.
 */
const shorten = (path: string): string => {
  if (path.length <= SHORTEN_ABOVE) return path;
  const separator = path.includes('/') ? '/' : '\\';
  const parts = path.replace(/[\\/]+$/, '').split(separator);
  const tailLength = parts[parts.length - 1] === '.git' ? 2 : 1;
  const headLength = parts[0] === '' ? 3 : 2;
  if (parts.length <= headLength + tailLength) return path;
  const shortened = [...parts.slice(0, headLength), '…', ...parts.slice(-tailLength)].join(separator);
  return shortened.length < path.length ? shortened : path;
};

/**
 * A coarse pointer gives every button a 44px box, which would triple a one-line rail row; like the transcript's tool
 * rows, the box keeps its own size and an invisible, centred 44px hit area is laid over it.
 */
const REVEAL_CLASS = [
  'relative m-0 block min-w-0 cursor-pointer break-all border-0 bg-transparent p-0 text-left',
  'font-[inherit] text-[length:inherit] leading-[inherit] text-[color:inherit]',
  'focus-visible:outline-focus focus-visible:outline-offset-focus',
  '[@media(pointer:coarse)]:!min-h-0 [@media(pointer:coarse)]:!min-w-0',
  "after:absolute after:left-1/2 after:top-1/2 after:h-[var(--target-floor,0px)] after:w-[var(--target-floor,0px)] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
].join(' ');

/**
 * A long path, shown short, whole on request. A real button, so a tap, Enter and Space all reveal it; its accessible
 * name is always the full path (a screen reader never gets the ellipsis); and a copy writes the full path whichever
 * form is on screen.
 */
function PathValue({ path }: { readonly path: string }) {
  const [revealed, setRevealed] = useState(false);
  const short = shorten(path);
  if (short === path) return <>{path}</>;
  const copyWhole = (event: ClipboardEvent<HTMLButtonElement>): void => {
    event.clipboardData.setData('text/plain', path);
    event.preventDefault();
  };
  return (
    <button
      type="button"
      aria-label={path}
      aria-expanded={revealed}
      title={path}
      className={REVEAL_CLASS}
      onClick={() => setRevealed(shown => !shown)}
      onCopy={copyWhole}
    >
      {revealed ? path : short}
    </button>
  );
}

/**
 * The Git folder beside its icon. A short one keeps the icon on the text's baseline; a shortened one is a button whose
 * baseline a flex row misreads, so the icon is taken out of the flow and the button sits in ordinary block flow.
 */
function GitFolder({ path }: { readonly path: string }) {
  if (shorten(path) === path) {
    return (
      <span className="inline-flex min-w-0 items-baseline gap-1">
        <FolderGit2 className="translate-y-0.5 shrink-0 text-muted" size={12} aria-hidden="true" />
        {path}
      </span>
    );
  }
  return (
    <span className="relative block min-w-0 pl-4">
      <FolderGit2 className="absolute left-0 top-[0.2em] text-muted" size={12} aria-hidden="true" />
      <PathValue path={path} />
    </span>
  );
}

/** One fact on the rail: its tick, its term, its value. */
function RailFact({
  term,
  children,
  mono = false,
}: {
  readonly term: string;
  readonly children: ReactNode;
  readonly mono?: boolean;
}) {
  return (
    <div className="relative grid grid-cols-[4.25rem_minmax(0,1fr)] items-baseline gap-x-sm gap-y-0 py-0.5 pl-md">
      {/* The tick joining this fact to the rail. Decorative: the <dt> carries the
          meaning, and the offset is positive so no negative inset is needed. */}
      <span aria-hidden="true" className="absolute left-0 top-[0.6em] h-px w-sm bg-border-strong" />
      <dt className={TERM_CLASS}>{term}</dt>
      <dd className={mono ? `mono ${VALUE_CLASS}` : VALUE_CLASS}>{children}</dd>
    </div>
  );
}

export function ProjectProvenance({ project }: { readonly project: ProjectInfo }) {
  const source = projectSourceLabel(project.source);
  return (
    /* `relative` is load-bearing rather than tidy: the rail and its ticks are
       absolutely positioned, and inside a statically positioned scrollport an
       absolute box escapes to the fixed shell instead of being clipped here. */
    <div className="relative" data-project-provenance={project.path}>
      <span aria-hidden="true" className="absolute bottom-1 left-0 top-1 w-px bg-border-strong" />
      <dl className="m-0 grid gap-0">
        {source !== null && (
          <RailFact term="Source">
            <span
              className="inline-block rounded-control border border-border-strong bg-surface px-1.5 py-0.5 text-meta font-medium text-fg-soft"
              data-project-source={project.source}
            >
              {source}
            </span>
          </RailFact>
        )}
        <RailFact term="Path" mono={true}>
          <PathValue path={project.path} />
        </RailFact>
        {project.createdAt !== undefined && <RailFact term="Added">{project.createdAt.slice(0, 10)}</RailFact>}
        <RailFact term="Git" mono={project.git !== undefined}>
          {project.git === undefined ? (
            <span className="text-faint">not a Git repository</span>
          ) : (
            <GitFolder path={project.git.commonDirectory} />
          )}
        </RailFact>
      </dl>
    </div>
  );
}
