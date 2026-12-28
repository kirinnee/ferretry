import {
  CodeCopy,
  type CodeNode,
  decoratedCodeNodes,
  REFERENCE_ARCHIVED_ATTRIBUTE,
  referenceIdentity,
  referenceTitle,
  revalidateReference,
  useHighlight,
} from '@ferretry/app';
import { TextLink } from '@ferretry/app/ui';
import type { CodeSlotProps, InlineCodeSlotProps, LinkSlotProps, Slots } from 'durian-hypermedia/react/strict';
import type { MouseEvent, ReactNode } from 'react';
import { type ReferenceProof, referenceClick, useReferenceProof } from './reference-proof.tsx';

/**
 * THE MARKDOWN ELEMENTS A MESSAGE DRAWS BY OUR OWN RULES, handed to Durian's slots (upstream ask C1 items 1–3): a link
 * opens where every outside link opens ("Open links in"), code carries our colours and the references proved inside it.
 * They are module-level components, never rebuilt, so a re-render of a message never remounts what they drew.
 */

/** A modified or non-primary press is the reader asking the browser for a new tab: it is never taken. */
const browserKeeps = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** A link to a heading of the SAME message scrolls to it; it does not touch the address bar or the app's router. */
function jumpToHeading(event: MouseEvent<HTMLAnchorElement>): void {
  if (browserKeeps(event)) return;
  const id = decodeURIComponent((event.currentTarget.getAttribute('href') ?? '').slice(1));
  const heading = id === '' ? null : event.currentTarget.ownerDocument.getElementById(id);
  if (heading === null) return;
  event.preventDefault();
  heading.scrollIntoView({ block: 'start' });
}

/**
 * A relative link inside a FILE. A link to a file stays text until a folder listing proves the file (the same proof, grants
 * and fence as an `@file`); proved, it is a link that opens that file in Files (at its line, for `#L10`); asked and not opened (missing, a folder, or not readable: the proof cannot tell them apart), it
 * is text that says so. Outside a file (`fileLink` is absent) a relative link is just its words.
 */
function FileLink({
  href,
  title,
  proof,
  children,
}: {
  readonly href: string;
  readonly title: string | undefined;
  readonly proof: ReferenceProof;
  readonly children: ReactNode;
}) {
  const state = proof.fileLink?.(href) ?? { kind: 'text' as const };
  if (state.kind === 'text') return <>{children}</>;
  if (state.kind === 'missing')
    return (
      <span
        className="fy-file-link-missing"
        title={`Can't open: no such file in this project, or it can't be read (${state.path})`}
      >
        {children}
        <span className="fy-file-link-note"> (can't open)</span>
      </span>
    );
  const { target } = state;
  return (
    <a
      className="fy-file-link"
      href={proof.destination(target)}
      onClick={referenceClick(
        proof,
        target,
        again => again.kind === 'file' && proof.trusted.file?.(again.path) != null,
      )}
      title={title ?? (target.kind === 'file' ? target.path : undefined)}
    >
      {children}
    </a>
  );
}

function HypermediaLink({ href, title, external, children }: LinkSlotProps) {
  const proof = useReferenceProof();
  if (external)
    return (
      <TextLink href={href} title={title}>
        {children}
      </TextLink>
    );
  // A page of the document this text is a page of: only that document can say so (`ReferenceSurface.pageLink`).
  const page = href.startsWith('#') ? null : (proof?.pageLink?.(href) ?? null);
  if (page !== null)
    return (
      <a
        className="fy-page-link"
        href={page.href}
        onClick={event => {
          if (browserKeeps(event)) return;
          event.preventDefault();
          page.open();
        }}
        title={title ?? page.title}
      >
        {children}
      </a>
    );
  // The URL policy lets through only `#anchor` besides the outside web (and, in a file, a relative path); anything else is text.
  if (!href.startsWith('#'))
    return proof?.fileLink === undefined ? (
      <>{children}</>
    ) : (
      <FileLink href={href} title={title} proof={proof}>
        {children}
      </FileLink>
    );
  return (
    <a href={href} onClick={jumpToHeading} title={title}>
      {children}
    </a>
  );
}

const ENTITY = /&(?:amp|lt|gt|quot|#x27|#39);/gu;
const ENTITY_TEXT: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#x27;': "'",
  '&#39;': "'",
};
const TOKEN = /<span class="([^"]*)">|<\/span>|[^<]+/gu;

const textOfNodes = (nodes: readonly CodeNode[]): string =>
  nodes.map(node => (node.kind === 'span' ? textOfNodes(node.children) : node.text)).join('');

/**
 * Highlighter markup read back into nodes (highlight.js emits one shape: nested `<span class>` around escaped text), or
 * `null` when it is anything else or does not add up to `source` byte for byte. The colours reach the DOM as React
 * elements, never as an HTML string, so the page's Trusted Types policy has nothing to approve.
 */
function nodesOfMarkup(html: string, source: string): CodeNode[] | null {
  const root: CodeNode[] = [];
  const open: { readonly className: string; readonly children: CodeNode[] }[] = [];
  let cursor = 0;
  for (const match of html.matchAll(TOKEN)) {
    if (match.index !== cursor) return null;
    cursor = match.index + match[0].length;
    if (match[1] !== undefined) {
      open.push({ className: match[1], children: [] });
      continue;
    }
    if (match[0] === '</span>') {
      const closed = open.pop();
      if (closed === undefined) return null;
      (open.at(-1)?.children ?? root).push({ kind: 'span', className: closed.className, children: closed.children });
      continue;
    }
    (open.at(-1)?.children ?? root).push({
      kind: 'text',
      text: match[0].replace(ENTITY, entity => ENTITY_TEXT[entity] ?? entity),
    });
  }
  if (cursor !== html.length || open.length > 0) return null;
  return textOfNodes(root) === source ? root : null;
}

function CodeNodes({
  nodes,
  proof,
  path,
}: {
  readonly nodes: readonly CodeNode[];
  readonly proof: ReferenceProof | null;
  readonly path: string;
}) {
  return (
    <>
      {nodes.map((node, index): ReactNode => {
        const key = `${path}.${index}`;
        if (node.kind === 'text') return node.text;
        if (node.kind === 'span')
          return (
            <span className={node.className} key={key}>
              <CodeNodes nodes={node.children} path={key} proof={proof} />
            </span>
          );
        if (proof === null) return node.text;
        const target = node.reference;
        return (
          <a
            key={key}
            data-fy-reference={referenceIdentity(target)}
            {...(target.kind === 'project' && target.archived ? { [REFERENCE_ARCHIVED_ATTRIBUTE]: '' } : {})}
            href={proof.destination(target)}
            onClick={referenceClick(proof, target, t => revalidateReference(t, proof.trusted) !== null)}
            title={referenceTitle(target)}
          >
            {node.text}
          </a>
        );
      })}
    </>
  );
}

/** Code with its proved references decorated, or `null` when there is nothing to decorate (the caller draws it plain). */
function decorated(proof: ReferenceProof | null, code: string, html: string | null): CodeNode[] | null {
  if (proof === null) return null;
  return decoratedCodeNodes({ code, html, resolvers: proof.trusted, isOpenable: proof.hasOpener });
}

export function HypermediaCode({ lang, text }: CodeSlotProps) {
  const proof = useReferenceProof();
  const language = lang.toLowerCase();
  const html = useHighlight(language)(text, language);
  const nodes = decorated(proof, text, html) ?? (html === null ? null : nodesOfMarkup(html, text));
  return (
    <div className="code-block fy-code">
      {lang === '' ? null : <span className="code-lang">{lang}</span>}
      <pre className="ch-pre">
        <code className={html === null ? undefined : `hljs language-${language}`}>
          {nodes === null ? text : <CodeNodes nodes={nodes} path="code" proof={proof} />}
        </code>
      </pre>
      <CodeCopy text={text} />
    </div>
  );
}

export function HypermediaInlineCode({ text }: InlineCodeSlotProps) {
  const proof = useReferenceProof();
  const nodes = decorated(proof, text, null);
  return <code>{nodes === null ? text : <CodeNodes nodes={nodes} path="inline" proof={proof} />}</code>;
}

/** The slots a message is drawn with. Module-level: Durian keys its settings on this object's identity. */
export const HYPERMEDIA_SLOTS: Slots = {
  Code: HypermediaCode,
  InlineCode: HypermediaInlineCode,
  Link: HypermediaLink,
};
