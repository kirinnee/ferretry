/**
 * ONE reference surface per ferret, shared by every Markdown reader in it.
 *
 * The reference standard is only one standard if the transcript, a notice, task prose, Agenda prose, a file preview
 * and the composer's preview all read the same grammar, ask the same resolvers, and open the same destinations.
 * Passing six props down six different trees would guarantee they drift, so the surface is assembled ONCE where the
 * daemon client and the ferret live (the chat screen), and every reader takes it from context.
 *
 * PROOF IS STILL PER-KIND, AND ABSENCE IS HONEST. A resolver is supplied only when this ferret can actually prove that
 * kind, and a kind with no opener renders as prose rather than as a link that goes nowhere. A surface with nothing wired
 * is exactly the default value of this context, which is why the default is an empty object and not a set of stubs.
 *
 * MULTI-DAEMON. The surface is built for one daemon: the agent resolver stamps its daemon onto every answer, and every
 * click destination is in that daemon, so a reference in one daemon's transcript cannot open another daemon's file,
 * terminal or ferret.
 *
 * What stays with the chat screen: the BUILDER that assembles a surface from a ferret's fleet slice, its cards, its
 * agenda ledger, skills, terminals and browser (today's `sessionReferenceSurface`). It reads those through their owners'
 * contracts, which the shell does not import.
 */

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { MarkdownAstFenceNode, MarkdownProps } from '../prose/markdown.tsx';

/**
 * The door a surface lends for a fence kind it draws by itself (Conversation's `fy-render` blocks, drawn by its hypermedia
 * reader, never by Markdown): `draw` returns what to put in place of the plain code, or `null` to leave it code. The
 * object must be stable between renders.
 */
export interface ReferenceFences {
  readonly draw: (fence: {
    readonly node: MarkdownAstFenceNode | undefined;
    readonly onTaskOpen: ((id: string, opener?: HTMLElement | null) => void) | undefined;
  }) => ReactNode | null;
}

/** A file of the ferret's own, as a picture or a part of a text names it: in its media folder, or by a path in its folder. */
export interface ReferenceMediaFile {
  readonly folder: 'media' | 'workspace';
  readonly path: string;
}

/**
 * The door a surface lends for the files a text shows (a picture, a sound, a film, a PDF): the file's bytes, read as the reader and by the reader's own
 * rights, or why not, in one short sentence. A path goes in; no client, address or token comes out. Without it such a file is said not to be
 * shown, and nothing is asked. The object must be stable between renders.
 */
export interface ReferenceMedia {
  readonly read: (
    file: ReferenceMediaFile,
    signal: AbortSignal,
  ) => Promise<{ readonly bytes: Uint8Array<ArrayBuffer> } | { readonly refused: string }>;
}

/** A link from one page of a document to another page of the SAME document, proved by the document that holds both. */
export interface PageLink {
  /** The page's own name, for the reader who asks where the link goes. */
  readonly title: string;
  /** The page's address in this app: what a new tab opens. A plain press never uses it. */
  readonly href: string;
  readonly open: () => void;
}

/** Everything a Markdown reader needs to prove and to open a reference. */
export type ReferenceSurface = Omit<MarkdownProps, 'text' | 'className' | 'copyable'> & {
  readonly fences?: ReferenceFences;
  readonly media?: ReferenceMedia;
  /** The same door for the files of ANOTHER ferret of this machine, by its id: its words stand in this one's chat, and name its own files ({@link WrittenBy}). */
  readonly mediaOf?: (ferret: string) => ReferenceMedia;
  /**
   * Lent only by a document of several pages, round the text of the page it shows: what a relative link written there (`rain.md#why`)
   * stands for, or `null` when it is no page of this document (it is then its words). It names no file, no address and no other
   * document. A chat never lends it.
   */
  readonly pageLink?: (href: string) => PageLink | null;
};

/** Nothing proved and nothing openable: reference-shaped text stays prose. */
const NO_SURFACE: ReferenceSurface = {};

const ReferenceSurfaceContext = createContext<ReferenceSurface>(NO_SURFACE);

/** The surface this reader sits in, or the honest empty one outside a ferret. */
export const useReferenceSurface = (): ReferenceSurface => useContext(ReferenceSurfaceContext);

export function ReferenceSurfaceProvider({
  surface,
  children,
}: {
  readonly surface: ReferenceSurface;
  readonly children: ReactNode;
}) {
  return <ReferenceSurfaceContext.Provider value={surface}>{children}</ReferenceSurfaceContext.Provider>;
}

/**
 * WORDS OF ANOTHER FERRET, standing in this one's chat (a letter it sent, the result of a helper). Two ferrets of one repository have the same paths in
 * two folders, so a file these words show is read from the ferret that WROTE them; with nobody known to have written them (`ferret` is
 * `undefined`: the program's own words, an old letter with no id) from nobody, and the reason stands in the file's place.
 */
export function WrittenBy({ ferret, children }: { readonly ferret: string | undefined; readonly children: ReactNode }) {
  const surface = useReferenceSurface();
  const theirs = useMemo((): ReferenceSurface => {
    const { media: _own, ...rest } = surface;
    const media = ferret === undefined ? undefined : surface.mediaOf?.(ferret);
    return media === undefined ? rest : { ...rest, media };
  }, [surface, ferret]);
  return <ReferenceSurfaceProvider surface={theirs}>{children}</ReferenceSurfaceProvider>;
}
