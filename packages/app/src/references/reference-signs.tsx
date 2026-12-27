/**
 * THE SIGN BEFORE EVERY REFERENCE, from ONE table, drawn by ONE component (the owner, 2026-12-26: "i like the special sigil with icon, can you
 * do it with all the other sigils?"). `#T13` already stood with its layers; this is the same for every proved reference in prose.
 *
 *  - ONE TABLE: the kind of a reference to its sign. No two kinds share a sign, and a plugin that shows the same thing elsewhere uses the
 *    same icon (the topic's layers, the agenda's inbox, a project's folder, a terminal's terminal).
 *  - ONE COLOUR: the sign is the link's own colour (`currentColor`); the sign says the kind, the colour does not.
 *  - ONE RENDERER: {@link ReferenceLink} is the only element that draws a proved reference in prose, in a chat message and in a Markdown
 *    text alike. References inside CODE keep no sign (the code's own colour and the underline only).
 *  - SIGN AND NAME NEVER PART: the sign and the first word of the name stand in one no-break run; a long path may break after it.
 *  - A SCREEN READER hears the name, never the sign (it is hidden), and, for a terminal, a page or a file, what it is: "terminal dev".
 *  - COPYING gives the written form: a terminal drawn as "dev" copies as `%terminal:dev`.
 */
import {
  FileText,
  Folder,
  Globe,
  Inbox,
  Layers,
  type LucideIcon,
  PawPrint,
  Paperclip,
  Repeat,
  SquareCheck,
  Terminal,
  WandSparkles,
} from 'lucide-react';
import type { ClipboardEvent, ComponentPropsWithoutRef, MouseEventHandler, ReactNode } from 'react';
import {
  formatReference,
  REFERENCE_ARCHIVED_ATTRIBUTE,
  type ResolvedReference,
  referenceIdentity,
  referenceTitle,
} from './grammar.ts';

/** The kinds that have a sign: every family, and the three surfaces told apart. */
export type ReferenceSignKey = Exclude<ResolvedReference['kind'], 'surface'> | 'terminal' | 'browser' | 'attachment';

interface ReferenceSign {
  readonly icon: LucideIcon;
  /** The ferret's paw is solid: drawn as an outline at 15 px it reads as a flower. */
  readonly filled?: true;
  /** What a screen reader hears before the name, for the kinds whose name alone does not say what they are. */
  readonly said?: string;
}

export const REFERENCE_SIGNS: Readonly<Record<ReferenceSignKey, ReferenceSign>> = {
  agent: { icon: PawPrint, filled: true },
  file: { icon: FileText },
  task: { icon: SquareCheck },
  attention: { icon: Inbox },
  topic: { icon: Layers },
  loop: { icon: Repeat },
  project: { icon: Folder },
  skill: { icon: WandSparkles },
  terminal: { icon: Terminal, said: 'terminal' },
  browser: { icon: Globe, said: 'page' },
  attachment: { icon: Paperclip, said: 'file' },
};

export const referenceSignKey = (target: ResolvedReference): ReferenceSignKey =>
  target.kind === 'surface' ? target.surface : target.kind;

/** How much of the name stands with the sign in the one no-break run. */
const LEAD_CHARS = 14;

/** The words a proved reference is drawn with: a terminal or a page by its name alone, a sent file by its own name, the rest as written. */
const wordsOf = (target: ResolvedReference, written: ReactNode): ReactNode => {
  if (target.kind !== 'surface') return written;
  if (target.label !== undefined) return target.label;
  return target.surface === 'attachment' ? written : target.key;
};

/** The sign alone (aria-hidden: the words say it). */
function Sign({ target }: { readonly target: ResolvedReference }) {
  const { icon: Icon, filled } = REFERENCE_SIGNS[referenceSignKey(target)];
  return (
    <Icon
      aria-hidden="true"
      className="kt-ref-sign"
      data-reference-sign={referenceSignKey(target)}
      focusable="false"
      size="0.95em"
      strokeWidth={2.2}
      {...(filled === undefined ? {} : { fill: 'currentColor' })}
    />
  );
}

export interface ReferenceLinkProps
  extends Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'onClick' | 'title' | 'children'> {
  readonly target: ResolvedReference;
  readonly href: string;
  readonly onClick: MouseEventHandler<HTMLAnchorElement>;
  /** The words as written (`&F12`, `:zelda`, `@src/boats.ts:12`); a terminal, a page or a sent file is drawn by its name instead. */
  readonly children: ReactNode;
}

/** ONE PROVED REFERENCE IN PROSE, as a link: its sign, then its words. The proof and the opening are the caller's. */
export function ReferenceLink({ target, href, onClick, children, ...rest }: ReferenceLinkProps) {
  const words = wordsOf(target, children);
  const said = REFERENCE_SIGNS[referenceSignKey(target)].said;
  // Sign and the first part of the name never part at a line's end; the rest of a long name may break.
  const lead = typeof words === 'string' ? words.slice(0, Math.max(words.search(/\s/u), 0) || LEAD_CHARS) : undefined;
  const tail = typeof words === 'string' && lead !== undefined ? words.slice(lead.length) : undefined;
  // A copy of just this link gives the written form (`%terminal:dev`), not the short name that is drawn.
  const copyWritten = (event: ClipboardEvent<HTMLAnchorElement>): void => {
    if (target.kind !== 'surface' || words === children) return;
    const picked = globalThis.getSelection?.()?.toString().trim();
    if (picked === undefined || picked !== (typeof words === 'string' ? words : '')) return;
    event.clipboardData.setData('text/plain', formatReference(target));
    event.preventDefault();
  };
  return (
    <a
      data-fy-reference={referenceIdentity(target)}
      {...(target.kind === 'project' && target.archived ? { [REFERENCE_ARCHIVED_ATTRIBUTE]: '' } : {})}
      {...(said === undefined || typeof words !== 'string' ? {} : { 'aria-label': `${said} ${words}` })}
      {...rest}
      href={href}
      onClick={onClick}
      onCopy={copyWritten}
      title={referenceTitle(target)}
    >
      {lead === undefined || tail === undefined ? (
        <>
          <Sign target={target} />
          {words}
        </>
      ) : (
        <>
          <span className="kt-ref-lead">
            <Sign target={target} />
            {lead}
          </span>
          {tail}
        </>
      )}
    </a>
  );
}
