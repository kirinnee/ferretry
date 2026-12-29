import {
  type CodeReference,
  findReferences,
  type PageLink,
  type ReferenceResolvers,
  type ReferenceSurface,
  type ResolvedReference,
  referenceHref,
  resolveReference,
  useReferenceAnswers,
  useReferenceSurface,
  useScreenHref,
} from '@ferretry/app';
import type { FileLinks } from './use-file-links.ts';
import { createContext, type MouseEvent, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';

/**
 * WHAT A REFERENCE CHIP NEEDS FROM THE MESSAGE IT IS IN: how to prove a token, how to re-prove it, where it goes and
 * how to open it. It is assembled ONCE per message from this ferret's reference surface (`useReferenceSurface`, the
 * shell's one surface), so the transcript, a notice and an agenda card prove references the same way; a chip reads it
 * from context and never takes a resolver prop of its own.
 *
 * PROOF IS PER KIND AND ABSENCE IS HONEST (docs/reference-standard.md §6). `resolvers` prove at paint; `trusted`
 * re-prove, with a file answering only for a path already resolved; a kind with no opener is prose. This is the Markdown
 * reader's own logic, ported so the two readers cannot disagree (the parity suite holds them to it).
 *
 * An `@file` is proved by listing the session's folder, which costs a request: the whole message's candidates go in
 * ONE call here (not one per chip), and an answer for the previous text never paints a link in the next.
 */
/** What a link inside a file stands for NOW: not asked yet or no opener, proved (a link), or asked and no such file. */
export type FileLinkState =
  | { readonly kind: 'text' }
  | { readonly kind: 'open'; readonly target: ResolvedReference }
  | { readonly kind: 'missing'; readonly path: string };

export interface ReferenceProof {
  /** Only in a FILE's text: what a relative link written in that file points at, once proved (`fileBase`). */
  readonly fileLink?: (href: string) => FileLinkState;
  /** Only in a page of a document with several: the page a relative link names (`ReferenceSurface.pageLink`). */
  readonly pageLink?: (href: string) => PageLink | null;
  /** Proves a token at paint. */
  readonly resolvers: ReferenceResolvers;
  /** Re-proves a painted link (at paint and again at click). */
  readonly trusted: ReferenceResolvers;
  readonly hasOpener: (target: ResolvedReference) => boolean;
  readonly destination: (target: ResolvedReference) => string;
  readonly open: (target: ResolvedReference, opener: HTMLElement | null) => void;
}

const ProofContext = createContext<ReferenceProof | null>(null);

/** The proof of the message being drawn, or `null` outside one (a reference is then the text it was written as). */
export const useReferenceProof = (): ReferenceProof | null => useContext(ProofContext);

const EMPTY_PATHS: ReadonlyMap<string, string> = new Map();

interface ResolvedPaths {
  readonly key: string;
  /** The message text the answer was asked for: while it is the same, an older answer still stands for its own `@file` names. */
  readonly text: string;
  readonly paths: ReadonlyMap<string, string>;
}

/** The sentence a proved reference opens, by kind: the Markdown reader's own switch. */
function openReference(
  surface: ReferenceSurface,
  agentPath: (target: { readonly daemonId: string; readonly sessionId: string }) => string | undefined,
  target: ResolvedReference,
  opener: HTMLElement | null,
): void {
  switch (target.kind) {
    case 'agent': {
      const to = agentPath(target);
      if (to !== undefined) surface.onNavigate?.(to);
      return;
    }
    case 'file': {
      const reference: CodeReference = {
        path: target.path,
        ...(target.line === undefined ? {} : { line: target.line }),
        ...(target.endLine === undefined ? {} : { endLine: target.endLine }),
        ...(target.heading === undefined ? {} : { heading: target.heading }),
      };
      surface.onCodeReferenceOpen?.(reference, opener);
      return;
    }
    case 'task':
      surface.onTaskOpen?.(target.id, opener);
      return;
    case 'attention':
      surface.onAgendaOpen?.(target.id, opener);
      return;
    case 'topic':
      surface.onTopicOpen?.(target.id, opener);
      return;
    case 'loop':
      surface.onLoopOpen?.(target.id, opener);
      return;
    case 'pull':
      surface.onPullOpen?.(target, opener);
      return;
    case 'project':
      surface.onProjectOpen?.(target.handle, opener);
      return;
    case 'surface':
      surface.onSurfaceOpen?.(target, opener);
      return;
    case 'skill':
      surface.onSkillOpen?.(target.name, opener);
      return;
  }
}

function openerOf(surface: ReferenceSurface, agentPath: (t: never) => string | undefined) {
  return (target: ResolvedReference): boolean => {
    switch (target.kind) {
      // A proved agent whose destination cannot be reached is still a dead link: the click is intercepted.
      case 'agent':
        return surface.onNavigate !== undefined && agentPath(target as never) !== undefined;
      case 'file':
        return surface.onCodeReferenceOpen !== undefined;
      case 'task':
        return surface.onTaskOpen !== undefined;
      case 'attention':
        return surface.onAgendaOpen !== undefined;
      case 'topic':
        return surface.onTopicOpen !== undefined;
      case 'loop':
        return surface.onLoopOpen !== undefined;
      case 'pull':
        return surface.onPullOpen !== undefined;
      case 'project':
        return surface.onProjectOpen !== undefined;
      case 'surface':
        return surface.onSurfaceOpen !== undefined;
      case 'skill':
        return surface.onSkillOpen !== undefined;
    }
  };
}

/** Provides the proof of ONE message's `text` to every chip and code span under it. */
export function ReferenceProofProvider({
  text,
  fileBase = null,
  fileLinks = null,
  children,
}: {
  readonly text: string;
  /** The path of the file this text IS, when it is a file's: relative links in it are read from its folder and proved like an `@file`. */
  readonly fileBase?: string | null;
  /** How a link inside that file is read (`use-file-links.ts`): absent until it has come, and for any text that is not a file's. */
  readonly fileLinks?: FileLinks | null;
  readonly children: ReactNode;
}) {
  const surface = useReferenceSurface();
  const screenHref = useScreenHref();
  const { resolveFilePaths, onCodeReferenceOpen } = surface;
  const linkCandidates = useMemo(
    () => (fileBase === null || fileLinks === null ? [] : fileLinks.fileLinkCandidates(fileBase, text)),
    [fileBase, fileLinks, text],
  );
  // Moves only when an answer to a token of THIS message does; the reads its kinds need start while it is on screen.
  const answersKey = useReferenceAnswers(surface.referenceAnswers, text);
  const candidates = useMemo(
    () => [
      ...new Set([
        ...findReferences(text).flatMap(match => (match.reference.kind === 'file' ? [match.reference.path] : [])),
        ...linkCandidates,
      ]),
    ],
    [linkCandidates, text],
  );
  const key = JSON.stringify(candidates);
  const [resolved, setResolved] = useState<ResolvedPaths | null>(null);

  useEffect(() => {
    if (!resolveFilePaths || !onCodeReferenceOpen || candidates.length === 0) return undefined;
    const controller = new AbortController();
    void resolveFilePaths(candidates, controller.signal)
      .then(paths => {
        if (!controller.signal.aborted) setResolved({ key, text, paths });
      })
      .catch(() => {
        // Resolution is an enhancement, never a reason prose should fail to render.
        if (!controller.signal.aborted) setResolved({ key, text, paths: EMPTY_PATHS });
      });
    return () => controller.abort();
  }, [candidates, key, onCodeReferenceOpen, resolveFilePaths, text]);

  // The reading of a file's links may arrive after the first listing and add names to ask about: the `@file` links the first listing proved
  // stay links while the second is on its way, as long as the text is the same (a different text starts from nothing).
  const paths =
    resolved === null ? EMPTY_PATHS : resolved.key === key || resolved.text === text ? resolved.paths : EMPTY_PATHS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the answers key is what makes the chips prove again
  const value = useMemo<ReferenceProof>(() => {
    const canonical = new Set(paths.values());
    const resolvers: ReferenceResolvers = {
      agent: surface.agentReferenceResolver,
      file: path => paths.get(path) ?? null,
      task: surface.taskReferenceResolver,
      attention: surface.agendaReferenceResolver,
      topic: surface.topicReferenceResolver,
      loop: surface.loopReferenceResolver,
      surface: surface.surfaceReferenceResolver,
      skill: surface.skillReferenceResolver,
      project: surface.projectReferenceResolver,
      pull: surface.pullReferenceResolver,
    };
    const agentPath = (target: { readonly daemonId: string; readonly sessionId: string }): string | undefined =>
      screenHref(target.daemonId, 'conversation', 'chat', { ferret: target.sessionId });
    const fileLink =
      fileBase === null || fileLinks === null
        ? undefined
        : (href: string): FileLinkState => {
            const link = fileLinks.relativeFileLink(fileBase, href);
            // Only a file this text was ASKED about can be called unreachable; a link the scan did not see stays its words.
            if (link === null || resolved?.key !== key || !linkCandidates.includes(link.path)) return { kind: 'text' };
            if (!paths.has(link.path)) return { kind: 'missing', path: link.path };
            // The same gate as an `@file`: a path the grammar will not write as a link (a name ending in a dot) stays text.
            const target = resolveReference(
              {
                kind: 'file',
                path: link.path,
                ...(link.line === undefined ? {} : { line: link.line }),
                ...(link.endLine === undefined ? {} : { endLine: link.endLine }),
                ...(link.heading === undefined ? {} : { heading: link.heading }),
              },
              resolvers,
            );
            return target !== null && openerOf(surface, agentPath as never)(target)
              ? { kind: 'open', target }
              : { kind: 'text' };
          };
    return {
      ...(fileLink === undefined ? {} : { fileLink }),
      ...(surface.pageLink === undefined ? {} : { pageLink: surface.pageLink }),
      resolvers,
      trusted: { ...resolvers, file: path => (canonical.has(path) ? path : null) },
      hasOpener: openerOf(surface, agentPath as never),
      destination: target =>
        target.kind === 'agent'
          ? (agentPath(target) ?? referenceHref(target))
          : target.kind === 'task'
            ? (surface.taskHref?.(target.id) ?? referenceHref(target))
            : target.kind === 'attention'
              ? (surface.agendaHref?.(target.id) ?? referenceHref(target))
              : target.kind === 'topic'
                ? (surface.topicHref?.(target.id) ?? referenceHref(target))
                : target.kind === 'loop'
                  ? (surface.loopHref?.(target.id) ?? referenceHref(target))
                  : target.kind === 'project'
                    ? (surface.projectHref?.(target.handle) ?? referenceHref(target))
                    : target.kind === 'pull'
                      ? (surface.pullHref?.(target) ?? referenceHref(target))
                      : referenceHref(target),
      open: (target, opener) => openReference(surface, agentPath, target, opener),
    };
  }, [answersKey, fileBase, fileLinks, key, linkCandidates, paths, resolved?.key, screenHref, surface]);

  return <ProofContext.Provider value={value}>{children}</ProofContext.Provider>;
}

/**
 * THE ONE CLICK BEHAVIOUR, shared by chips and code decorations. A modified or non-primary click is the reader asking
 * the browser for a new tab and is never intercepted. The target is asked again before it acts: the fleet, the
 * filesystem and the board move while a transcript sits on screen.
 */
export const referenceClick =
  (proof: ReferenceProof, target: ResolvedReference, revalidate: (target: ResolvedReference) => boolean) =>
  (event: MouseEvent<HTMLAnchorElement>): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (revalidate(target)) proof.open(target, event.currentTarget);
  };
