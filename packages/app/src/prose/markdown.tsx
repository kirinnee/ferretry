/**
 * Memoized markdown renderer for assistant prose.
 *
 * Parsing is expensive, so this is wrapped in `memo`: a live append elsewhere in
 * the transcript must not re-parse every assistant block already on screen. That
 * contract is why the resolvers arrive as stable props — an unstable resolver
 * identity defeats the memo and re-parses the whole transcript on every frame
 * (see `agentReferenceIdentityKey`).
 *
 * FENCES ARE HIGHLIGHTED BY THE SHARED REGISTRY, not by `rehype-highlight`. That
 * plugin brings lowlight and its own copy of Highlight.js's common set — a second
 * full parser bundle next to the one `code-block.tsx` already loaded, for a set of
 * languages this app enumerates exactly (`lib/highlight.ts`). A `code` renderer
 * does the same job against the shared registry, so the parsers are downloaded
 * once and only the ones we can actually use. An unknown or absent fence language
 * falls back to react-markdown's own escaped text. Nothing is auto-detected.
 *
 * PROOF, NOT SYNTAX. `remarkReferences` links only what a resolver proved, and
 * every rendered link is re-proved here before it is allowed to act: the reserved
 * envelope must parse, the transform-origin attribute must match, and the resolver
 * must still answer. A model that writes a reference-shaped href into its own
 * prose therefore gets inert text, not a live destination.
 *
 * MULTI-DAEMON. A resolved agent reference carries the `DaemonId` it was proved
 * against and navigates to that daemon's chat screen (`useScreenHref`), so a
 * reference in one daemon's transcript can never open a same-named session on
 * whichever daemon happens to be in front of the reader. kteam's renderer called
 * `navigate('/session/' + id)` — the single-daemon destination.
 *
 * EXTERNAL LINKS are `TextLink` (`ui/external-link.tsx`: a plain press on an address Ferretry has a page for opens that page), else the
 * same anchor every other outside link in the app is, so Settings › Appearance ›
 * "Open links in" decides where a tap goes: the reader's browser (the default)
 * or Ferretry's side panel. kteam wrapped them in `InAppBrowserLink` for the same
 * surface, with no choice.
 *
 * THE ELEMENT RENDERERS ARE MODULE CONSTANTS. react-markdown draws each element
 * with the component named for its tag, and React keeps an element only while its
 * TYPE is the same function. Renderers written inline were new functions on every
 * render, so any re-render of a message — a rebuilt reference surface, a resolved
 * file path — unmounted and remounted every link, table and `fy-render` block in
 * it: a running interactive page was thrown away and started again, and a table's
 * open full-screen sheet closed. The renderers below are defined once; what they
 * need from THIS message reaches them through `MarkdownRenderingContext`.
 *
 * Ported from kteam's `src/components/Markdown.tsx`.
 */

import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { type CodeNode, decoratedCodeNodes } from '../references/code-spans.ts';
import {
  type AgendaId,
  type AgendaReferenceResolver,
  type AgentReferenceResolver,
  type CodeReference,
  findReferences,
  type PullReference,
  type PullReferenceResolver,
  parseReferenceHref,
  REFERENCE_ARCHIVED_ATTRIBUTE,
  REFERENCE_ORIGIN_ATTRIBUTE,
  type ReferenceResolvers,
  type ResolvedReference,
  type ResolvedSurfaceReference,
  referenceHref,
  referenceIdentity,
  referenceTitle,
  remarkReferences,
  revalidateReference,
  type SkillReferenceResolver,
  type SurfaceReferenceResolver,
  type ProjectReferenceResolver,
  type TaskReferenceResolver,
  type TopicReferenceResolver,
  type LoopReferenceResolver,
} from '../references/grammar.ts';
import { ReferenceLink } from '../references/reference-link.tsx';
import { useScreenHref } from '../router/screen-href.ts';
import { trustedHighlight } from '../security/trusted-types.ts';
import { type ReferenceAnswers, useReferenceAnswers } from '../references/reference-demand.ts';
import { useReferenceSurface } from '../references/reference-surface.tsx';
import { LOCATION_FENCE_LANGUAGE, parseLocationBlock } from '../shared/location-share.ts';
import { LocationChip } from '../shared/location-chip.tsx';
import type { ClipboardWriter } from '../ui/copy-button.tsx';
import { useAddressesStay } from '../links/own-pages.tsx';
import { ownAppComputer } from '../links/own-app-path.ts';
import { useOptionalShell } from '../shell/context.tsx';
import { TextLink } from '../ui/external-link.tsx';
import { fenceLanguage, useHighlight } from './highlight.ts';
import { CodeCopy } from './code-copy.tsx';
import { CopyableFence, CopyableSpan } from './markdown-copy.tsx';
import { MarkdownTable } from './markdown-table.tsx';
import { remarkTableLabels } from './remark-table-labels.ts';

/**
 * Resolves authored file candidates to canonical session-relative paths. Injected
 * rather than imported: this component is a renderer, and the filesystem read
 * belongs to the host that already holds the daemon connection and the session cwd.
 */
type FilePathResolver = (candidates: readonly string[], signal: AbortSignal) => Promise<ReadonlyMap<string, string>>;

const EMPTY_RESOLVED_PATHS: ReadonlyMap<string, string> = new Map();

interface ResolvedCodeReferences {
  readonly key: string;
  readonly paths: ReadonlyMap<string, string>;
}

interface MarkdownAstLinkNode {
  properties?: Readonly<Record<string, unknown>>;
}

interface MarkdownAstChildNode {
  readonly type?: string;
  readonly tagName?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  // `value` is `unknown` rather than `string` because this is a structural read
  // of a foreign AST, and the `typeof` guard that consumes it is a runtime
  // check on a runtime shape — not a restatement of a type we were handed.
  readonly children?: readonly { readonly type?: string; readonly value?: unknown }[];
}

export interface MarkdownAstFenceNode {
  readonly children?: readonly MarkdownAstChildNode[];
}

/**
 * The authored body of an `fy-location` fence, or null for every other `<pre>`.
 * Read from the language class: unlike `fy-render` this block does no harm when an
 * author writes one, because the chip draws only numbers and one cleaned label.
 *
 * @internal Exported so the read has a focused regression of its own.
 */
export function locationFenceBody(node: MarkdownAstFenceNode | null | undefined): string | null {
  const code = node?.children?.[0] as
    | (MarkdownAstChildNode & { readonly properties?: { readonly className?: unknown } })
    | undefined;
  if (code?.type !== 'element' || code.tagName !== 'code') return null;
  const classes = code.properties?.className;
  if (!Array.isArray(classes) || !classes.includes(`language-${LOCATION_FENCE_LANGUAGE}`)) return null;
  const body = code.children?.[0];
  if (body?.type !== 'text' || typeof body.value !== 'string') return null;
  return body.value.replace(/\n$/u, '');
}

/**
 * @internal Exported so the forged-link policy has a focused regression: a link
 * whose origin mark does not match its payload is never re-proved at all.
 */
export function referenceHasTrustedOrigin(
  node: MarkdownAstLinkNode | null | undefined,
  reference: ResolvedReference,
  resolvers: ReferenceResolvers,
): ResolvedReference | null {
  if (node?.properties?.[REFERENCE_ORIGIN_ATTRIBUTE] !== referenceIdentity(reference)) return null;
  return revalidateReference(reference, resolvers);
}

/** What react-markdown hands the renderer for one tag: the element's own props and its hast node. */
type ElementProps<Tag extends 'a' | 'code' | 'pre' | 'table' | 'th'> = ComponentProps<Tag> & ExtraProps;

const fenceText = (node: unknown): string => {
  const text = (value: unknown): string => {
    const v = value as { readonly value?: unknown; readonly children?: readonly unknown[] };
    if (typeof v.value === 'string') return v.value;
    return (v.children ?? []).map(text).join('');
  };
  return text(node).replace(/\n$/u, '');
};

export interface MarkdownProps {
  readonly text: string;
  readonly className?: string;
  /**
   * Draws a Markdown heading (`#` … `######`) as bold body text, never as an h1–h6. For prose that sits inside a
   * card's own structure (an agenda segment), where a pasted heading would out-shout the card's labels. Off by default.
   */
  readonly demoteHeadings?: boolean;
  /** Puts a Copy button on every code fence and inline code span, writing through this clipboard. Off by default. */
  readonly copyable?: ClipboardWriter;
  /** Proves `:callsign` against one daemon's live fleet. Without it, prose. */
  readonly agentReferenceResolver?: AgentReferenceResolver;
  /** Proves `&task` against the daemon's board. Syntax alone never links. */
  readonly taskReferenceResolver?: TaskReferenceResolver;
  /** Proves `!attention` against this session's ledger. */
  readonly agendaReferenceResolver?: AgendaReferenceResolver;
  /** Proves `#T12` against this machine's topics. */
  readonly topicReferenceResolver?: TopicReferenceResolver;
  /** Proves `~L4` against this machine's loops. */
  readonly loopReferenceResolver?: LoopReferenceResolver;
  /** Proves `%terminal:…` against the surfaces THIS session owns. It is also what
   *  makes a tombstone possible: only this resolver can say "closed" rather than
   *  "unknown". */
  readonly surfaceReferenceResolver?: SurfaceReferenceResolver;
  /** Proves `/skill` and `$skill` against this session's own skills catalog. */
  readonly skillReferenceResolver?: SkillReferenceResolver;
  /** Proves `+project` against the machine's project list, aliases included. Without it, prose. */
  readonly projectReferenceResolver?: ProjectReferenceResolver;
  /** Proves `%pull:owner/repo#7` against the repositories of the project the text stands in. */
  readonly pullReferenceResolver?: PullReferenceResolver;
  /** Session filesystem context. Without it, code-shaped text stays plain. */
  readonly resolveFilePaths?: FilePathResolver;
  readonly onTaskOpen?: (id: string, opener?: HTMLElement | null) => void;
  /**
   * Where a proved `&task` link points as an ordinary address, so a new tab or a middle click opens the task itself. A
   * plain click is still taken by `onTaskOpen` after the task is proved again. Absent: the reference envelope.
   */
  readonly taskHref?: (id: string) => string | undefined;
  /** Where a proved `^ask` points as an ordinary address (the item's own page), so a new tab or a middle click opens the item and not the chat again. */
  readonly agendaHref?: (id: string) => string | undefined;
  /** Where a proved `#topic` points as an ordinary address: its ferret's chat with the topic open beside it. */
  readonly topicHref?: (id: string) => string | undefined;
  readonly onTopicOpen?: (id: string, opener?: HTMLElement | null) => void;
  /** The page of a proved `~loop`. */
  readonly loopHref?: (id: string) => string | undefined;
  readonly onLoopOpen?: (id: string, opener?: HTMLElement | null) => void;
  /** Where a proved `%pull:` points as an ordinary address: the page of the pull request, at the file and lines it names. */
  readonly pullHref?: (reference: PullReference) => string | undefined;
  readonly onPullOpen?: (reference: PullReference, opener?: HTMLElement | null) => void;
  /** Where a proved `+project` points as an ordinary address (its page on the machine it was proved on), so a new tab or a middle click opens it. */
  readonly projectHref?: (handle: string) => string | undefined;
  /** Opens a proved project; the handle is the project's CURRENT one (the live index is asked for its address when the link is drawn and again when it is followed). */
  readonly onProjectOpen?: (handle: string, opener?: HTMLElement | null) => void;
  readonly onCodeReferenceOpen?: (reference: CodeReference, opener?: HTMLElement | null) => void;
  readonly onAgendaOpen?: (id: AgendaId, opener?: HTMLElement | null) => void;
  /** Focuses one proved live surface — the terminal or page the token names.
   *  Without it a proved surface stays inert text, exactly like a task reference
   *  in a surface that cannot open a task board. */
  readonly onSurfaceOpen?: (reference: ResolvedSurfaceReference, opener?: HTMLElement | null) => void;
  readonly onSkillOpen?: (name: string, opener?: HTMLElement | null) => void;
  /** In-app navigation for a proved agent reference. */
  readonly onNavigate?: (to: string) => void;
  /**
   * The answers behind this text's tokens (`reference-demand.ts`): the reads its kinds need start while it is on screen, and it
   * draws again only when one of its own tokens' answers changed. Without it the proofs above are read as they are.
   */
  readonly referenceAnswers?: ReferenceAnswers;
}

/**
 * WHAT THE ELEMENT RENDERERS READ FROM THE MESSAGE THEY ARE IN: its proofs, its openers and the
 * capabilities the surface named. A new value each render is fine — a context change re-renders the
 * renderers in place; only a change of the renderer FUNCTIONS would remount what they drew.
 */
interface MarkdownRendering {
  readonly copyable: ClipboardWriter | undefined;
  readonly trustedResolvers: ReferenceResolvers;
  readonly hasOpener: (target: ResolvedReference) => boolean;
  readonly destination: (target: ResolvedReference) => string;
  readonly referenceClick: (
    target: ResolvedReference,
    chain?: (event: MouseEvent<HTMLAnchorElement>) => void,
  ) => (event: MouseEvent<HTMLAnchorElement>) => void;
}

const MarkdownRenderingContext = createContext<MarkdownRendering | null>(null);

const useMarkdownRendering = (): MarkdownRendering => {
  const rendering = useContext(MarkdownRenderingContext);
  if (rendering === null) throw new Error('a Markdown element renderer was drawn outside <Markdown>');
  return rendering;
};

/**
 * Render decorated code back out. Text arrives as strings, so the code's own
 * bytes reach the DOM through React's own escaping; highlighter tokens keep
 * their class and their nesting, which is what preserves the theme colours.
 */
const renderCodeNodes = (rendering: MarkdownRendering, nodes: readonly CodeNode[], path: string): ReactNode[] =>
  nodes.map((node, index) => {
    const key = `${path}.${index}`;
    if (node.kind === 'text') return node.text;
    if (node.kind === 'span')
      return (
        <span className={node.className} key={key}>
          {renderCodeNodes(rendering, node.children, key)}
        </span>
      );
    return (
      <a
        key={key}
        data-fy-reference={referenceIdentity(node.reference)}
        {...(node.reference.kind === 'project' && node.reference.archived
          ? { [REFERENCE_ARCHIVED_ATTRIBUTE]: '' }
          : {})}
        href={rendering.destination(node.reference)}
        onClick={rendering.referenceClick(node.reference)}
        title={referenceTitle(node.reference)}
      >
        {node.text}
      </a>
    );
  });

/** A modified or non-primary press asks the browser for a new tab: it is never taken. */
const browserKeeps = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/**
 * A page of THIS app that somebody's words name: `/d/<computer>/…` of a computer this device is paired with (`links/own-app-path.ts` is strict about
 * what counts). It is an ordinary same-frame anchor, so the shell's own links (`shell/in-app-links.tsx`) take a plain press as a step of the router, with its
 * question about unsaved words: no new tab, no reload; Ctrl, Cmd and a middle press still give a new tab. A computer this device never paired keeps the
 * outside anchor: the shell would hand that press to the browser, and a page loaded anew in the same tab would end a voice call.
 */
function useOwnAppPage(href: string | undefined): boolean {
  const computer = href === undefined ? undefined : ownAppComputer(href);
  const shell = useOptionalShell();
  return computer !== undefined && shell?.runtime.daemons.get(computer) !== undefined;
}

function MarkdownLink({ node, href, onClick, children, ...rest }: ElementProps<'a'>) {
  const { trustedResolvers, hasOpener, destination, referenceClick } = useMarkdownRendering();
  const { pageLink } = useReferenceSurface();
  const ownAppPage = useOwnAppPage(href);
  const parsed = parseReferenceHref(href);
  if (parsed === null) {
    // A page of the document this text is a page of: only that document can say so.
    const page = href === undefined || href.startsWith('#') ? null : (pageLink?.(href) ?? null);
    if (page !== null)
      return (
        <a
          {...rest}
          className="fy-page-link"
          href={page.href}
          onClick={event => {
            onClick?.(event);
            if (browserKeeps(event)) return;
            event.preventDefault();
            page.open();
          }}
          title={rest.title ?? page.title}
        >
          {children}
        </a>
      );
    if (ownAppPage)
      return (
        <a {...rest} href={href} onClick={onClick}>
          {children}
        </a>
      );
    return (
      <TextLink href={href} onClick={onClick} {...rest}>
        {children}
      </TextLink>
    );
  }
  const target = referenceHasTrustedOrigin(node, parsed, trustedResolvers);
  if (!target || !hasOpener(target)) return <>{children}</>;
  return (
    <ReferenceLink
      href={destination(target)}
      onClick={referenceClick(target, onClick)}
      {...rest}
      proved={target}
      // The transform that made this link wrote one text into it: the token, or a sent file's name.
      text={[children].flat().join('')}
    />
  );
}

function MarkdownCode({ node: _node, className: fenceClassName, children, ...rest }: ElementProps<'code'>) {
  const rendering = useMarkdownRendering();
  const language = fenceLanguage(fenceClassName);
  const source = language ? String(children ?? '').replace(/\n$/u, '') : '';
  const highlight = useHighlight(language);
  const html = language ? highlight(source, language) : null;
  // REFERENCES INSIDE CODE. The code text is decorated, never
  // rewritten: `decoratedCodeNodes` answers null unless it can slice
  // this exact source — and for a highlighted fence, unless the
  // highlighter's markup reassembles into it byte for byte. Null keeps
  // the two renderings below exactly as they were.
  //
  // Only a literal string is offered for decoration. `String(children)`
  // is a lossy reading of anything else, and a reference is not worth a
  // corrupted snippet.
  const decoratable = typeof children === 'string' ? (language ? source : children) : null;
  const decorated =
    decoratable === null
      ? null
      : decoratedCodeNodes({
          code: decoratable,
          html,
          resolvers: rendering.trustedResolvers,
          isOpenable: rendering.hasOpener,
        });
  const element =
    decorated !== null ? (
      html === null ? (
        <code className={fenceClassName} {...rest}>
          {renderCodeNodes(rendering, decorated, 'code')}
        </code>
      ) : (
        <code className={`hljs language-${language}`}>{renderCodeNodes(rendering, decorated, 'code')}</code>
      )
    ) : html === null ? (
      // No language (inline code, bare fence) or an unknown one: hand it
      // back to react-markdown, which escapes it. Never raw HTML.
      <code className={fenceClassName} {...rest}>
        {children}
      </code>
    ) : (
      // Safe on the same contract `code-block.tsx` relies on:
      // `highlightToHtml` answers with highlight.js markup for a language
      // IT registered — which escapes the source it tokenizes — or null,
      // and the branch above covers every input it refused. Fence text is
      // never forwarded as markup.
      <code
        className={`hljs language-${language}`}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: highlighted output is the registry's own escaped markup, through the fy-highlight Trusted Types policy; every refusal is handled above
        dangerouslySetInnerHTML={{ __html: trustedHighlight(html) }}
      />
    );
  if (rendering.copyable === undefined) return element;
  return (
    <CopyableSpan text={String(children).replace(/\n$/u, '')} write={rendering.copyable}>
      {element}
    </CopyableSpan>
  );
}

/**
 * A fence: a location block draws as its chip, every other fence is the ordinary `<pre>` (highlighted or escaped by
 * `code`), with a quiet Copy at its corner, or the louder one where the surface asked for it (`copyable`: a command to run). Markdown draws NO illustration: a `fy-render` fence is
 * code here, on every surface; Conversation's `HypermediaProse` is the one reader that draws them.
 */
function MarkdownPre({ node, children, ...rest }: ElementProps<'pre'>) {
  const { copyable } = useMarkdownRendering();
  const locationBody = locationFenceBody(node as MarkdownAstFenceNode | undefined);
  const fix = locationBody === null ? null : parseLocationBlock(locationBody);
  if (fix !== null) return <LocationChip fix={fix} />;
  const fence = <pre {...rest}>{children}</pre>;
  if (copyable === undefined)
    return (
      <div className="fy-code">
        {fence}
        <CodeCopy text={fenceText(node)} />
      </div>
    );
  return (
    <CopyableFence text={fenceText(node)} write={copyable}>
      {fence}
    </CopyableFence>
  );
}

/**
 * THE RENDERERS, once for the whole app — see the header for why they must never be rebuilt.
 *
 * Tables wrap aggressively to fit the pane and may full-bleed past the prose
 * measure (`styles/index.css`: `.md table` / `.md-table-scroll`); a phone reads a
 * table as cards or as the real table, its own choice (`markdown-table.tsx`).
 *
 * kteam additionally set the explicit ARIA table roles
 * (`role="table"`/`rowgroup`/`row`/`cell`/`columnheader`) so the header-to-cell
 * association survived the phone layout switching cells to `display:block`.
 * Biome rejects every one of them as a redundant role and its errors are hard
 * failures, so they are deliberately not carried over. `scope="col"` is not
 * redundant and is kept: it is the header association a screen reader reads first.
 */
const MARKDOWN_COMPONENTS: Components = {
  a: MarkdownLink,
  code: MarkdownCode,
  pre: MarkdownPre,
  table: ({ node: _node, ...rest }: ElementProps<'table'>) => <MarkdownTable {...rest} />,
  th: ({ node: _node, ...rest }: ElementProps<'th'>) => <th scope="col" {...rest} />,
};

/** A heading drawn as bold body text: a paragraph holding a `strong`, so no h1–h6 outline is made by pasted prose. */
function DemotedHeading({ node: _node, children }: ComponentProps<'h1'> & ExtraProps) {
  return (
    <p data-demoted-heading="">
      <strong>{children}</strong>
    </p>
  );
}

const DEMOTED_HEADING_COMPONENTS: Components = {
  ...MARKDOWN_COMPONENTS,
  h1: DemotedHeading,
  h2: DemotedHeading,
  h3: DemotedHeading,
  h4: DemotedHeading,
  h5: DemotedHeading,
  h6: DemotedHeading,
};

export const Markdown = memo(function Markdown({
  text,
  className,
  demoteHeadings = false,
  copyable,
  agentReferenceResolver,
  taskReferenceResolver,
  agendaReferenceResolver,
  topicReferenceResolver,
  loopReferenceResolver,
  surfaceReferenceResolver,
  skillReferenceResolver,
  projectReferenceResolver,
  resolveFilePaths,
  onTaskOpen,
  taskHref,
  agendaHref,
  topicHref,
  onTopicOpen,
  loopHref,
  onLoopOpen,
  projectHref,
  onProjectOpen,
  pullReferenceResolver,
  pullHref,
  onPullOpen,
  onCodeReferenceOpen,
  onAgendaOpen,
  onSurfaceOpen,
  onSkillOpen,
  onNavigate,
  referenceAnswers,
}: MarkdownProps) {
  // Moves only when an answer to one of THIS text's tokens does, so the proofs below are read again for it alone.
  useReferenceAnswers(referenceAnswers, text);
  const asWritten = useAddressesStay();
  const screenHref = useScreenHref();
  const agentPath = (target: { readonly daemonId: string; readonly sessionId: string }): string | undefined =>
    screenHref(target.daemonId, 'conversation', 'chat', { ferret: target.sessionId });
  const codeReferenceCandidates = useMemo(
    () => [
      ...new Set(
        findReferences(text).flatMap(match => (match.reference.kind === 'file' ? [match.reference.path] : [])),
      ),
    ],
    [text],
  );
  const resolutionKey = JSON.stringify(codeReferenceCandidates);
  const [resolved, setResolved] = useState<ResolvedCodeReferences | null>(null);

  useEffect(() => {
    if (!resolveFilePaths || !onCodeReferenceOpen || codeReferenceCandidates.length === 0) return undefined;
    const controller = new AbortController();
    void resolveFilePaths(codeReferenceCandidates, controller.signal)
      .then(paths => {
        if (!controller.signal.aborted) setResolved({ key: resolutionKey, paths });
      })
      .catch(() => {
        // Resolution is an enhancement, never a reason prose should fail to
        // render. A missing, offline or older daemon leaves the authored text
        // plain.
        if (!controller.signal.aborted) setResolved({ key: resolutionKey, paths: EMPTY_RESOLVED_PATHS });
      });
    return () => controller.abort();
  }, [codeReferenceCandidates, onCodeReferenceOpen, resolutionKey, resolveFilePaths]);

  // An answer for the previous text must never briefly paint a live link in the
  // next one while its own existence checks are still in flight.
  const resolvedPaths = resolved?.key === resolutionKey ? resolved.paths : EMPTY_RESOLVED_PATHS;
  const canonicalPaths = useMemo(() => new Set(resolvedPaths.values()), [resolvedPaths]);
  const transformResolvers: ReferenceResolvers = {
    agent: agentReferenceResolver,
    file: path => resolvedPaths.get(path) ?? null,
    task: taskReferenceResolver,
    attention: agendaReferenceResolver,
    topic: topicReferenceResolver,
    loop: loopReferenceResolver,
    surface: surfaceReferenceResolver,
    skill: skillReferenceResolver,
    project: projectReferenceResolver,
    pull: pullReferenceResolver,
  };
  // Re-proving a rendered link asks whether its CANONICAL path is still one we
  // resolved, not whether the authored candidate maps to it again.
  const trustedResolvers: ReferenceResolvers = {
    ...transformResolvers,
    file: path => (canonicalPaths.has(path) ? path : null),
  };

  const openReference = (target: ResolvedReference, opener: HTMLElement | null): void => {
    switch (target.kind) {
      case 'agent':
        {
          const to = agentPath(target);
          if (to !== undefined) onNavigate?.(to);
        }
        break;
      case 'file':
        onCodeReferenceOpen?.(
          {
            path: target.path,
            ...(target.line === undefined ? {} : { line: target.line }),
            ...(target.endLine === undefined ? {} : { endLine: target.endLine }),
          },
          opener,
        );
        break;
      case 'task':
        onTaskOpen?.(target.id, opener);
        break;
      case 'attention':
        onAgendaOpen?.(target.id, opener);
        break;
      case 'topic':
        onTopicOpen?.(target.id, opener);
        break;
      case 'loop':
        onLoopOpen?.(target.id, opener);
        break;
      case 'pull':
        onPullOpen?.(target, opener);
        break;
      case 'project':
        onProjectOpen?.(target.handle, opener);
        break;
      case 'surface':
        onSurfaceOpen?.(target, opener);
        break;
      case 'skill':
        onSkillOpen?.(target.name, opener);
        break;
    }
  };

  const hasOpener = (target: ResolvedReference): boolean => {
    switch (target.kind) {
      case 'agent':
        // A proved agent whose destination cannot be reached is still a dead
        // link: the click handler prevents the browser's own navigation, so
        // without `onNavigate` the anchor would swallow the press and do nothing.
        return onNavigate !== undefined && agentPath(target) !== undefined;
      case 'file':
        return onCodeReferenceOpen !== undefined;
      case 'task':
        return onTaskOpen !== undefined;
      case 'attention':
        return onAgendaOpen !== undefined;
      case 'topic':
        return onTopicOpen !== undefined;
      case 'loop':
        return onLoopOpen !== undefined;
      case 'pull':
        return onPullOpen !== undefined;
      case 'project':
        return onProjectOpen !== undefined;
      case 'surface':
        return onSurfaceOpen !== undefined;
      case 'skill':
        return onSkillOpen !== undefined;
    }
  };

  const destination = (target: ResolvedReference): string =>
    target.kind === 'agent'
      ? (agentPath(target) ?? referenceHref(target))
      : target.kind === 'task'
        ? (taskHref?.(target.id) ?? referenceHref(target))
        : target.kind === 'attention'
          ? (agendaHref?.(target.id) ?? referenceHref(target))
          : target.kind === 'topic'
            ? (topicHref?.(target.id) ?? referenceHref(target))
            : target.kind === 'loop'
              ? (loopHref?.(target.id) ?? referenceHref(target))
              : target.kind === 'project'
                ? (projectHref?.(target.handle) ?? referenceHref(target))
                : target.kind === 'pull'
                  ? (pullHref?.(target) ?? referenceHref(target))
                  : referenceHref(target);

  /**
   * THE one click behaviour, shared by prose links and code decorations. A
   * modifier or non-primary click is the reader asking the browser for a new
   * tab, and is never intercepted.
   */
  const referenceClick =
    (target: ResolvedReference, chain?: (event: MouseEvent<HTMLAnchorElement>) => void) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      chain?.(event);
      if (browserKeeps(event)) return;
      event.preventDefault();
      openReference(target, event.currentTarget);
    };

  const rendering: MarkdownRendering = {
    copyable,
    destination,
    hasOpener,
    referenceClick,
    trustedResolvers,
  };

  return (
    <div className={`md min-w-0 max-w-full ${className ?? ''}`}>
      <MarkdownRenderingContext.Provider value={rendering}>
        <ReactMarkdown
          components={demoteHeadings ? DEMOTED_HEADING_COMPONENTS : MARKDOWN_COMPONENTS}
          // remarkTableLabels stamps each body cell with its column header as
          // `data-label`, which the mobile stacked-card layout prints. It must run
          // after remark-gfm has produced the table nodes.
          remarkPlugins={[
            remarkGfm,
            remarkTableLabels,
            [remarkReferences, { resolvers: transformResolvers, asWritten }],
          ]}
        >
          {text}
        </ReactMarkdown>
      </MarkdownRenderingContext.Provider>
    </div>
  );
});
