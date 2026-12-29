import { AddressesShown, CodeCopy, ProseView } from '@ferretry/app';
import { Button, ExternalLink, TextLink, VisibleRuns, writtenOut } from '@ferretry/app/ui';
import { type ReactNode, useMemo, useState } from 'react';
import { type Block, type Inline, parseVisible, visibleText } from './prose-model.ts';

/**
 * GitHub text, drawn inert (E4). It is built only from the tree `parseProse` makes, as React elements: there is no
 * `dangerouslySetInnerHTML`, no `<img>`, no script, no raw tag (React escapes the text), and a link is the app's one `TextLink`
 * (a new tab, or wherever the "Open links in" setting says; our own page for a pull request, run or issue of the same project; never a Ferretry reference), and a hidden control character
 * (a bidi override, a zero-width mark) is drawn as a visible chip, never passed on.
 *
 * An image is drawn as "image: <alt>" with a link to where the text lives on GitHub (`sourceUrl`, when it has such a place), because opening
 * a stranger's picture address from here would make this app fetch it for them.
 */
function drawInline(nodes: readonly Inline[], sourceUrl: string | undefined, key = ''): ReactNode[] {
  return nodes.map((node, index) => {
    const id = `${key}${String(index)}`;
    switch (node.kind) {
      case 'text':
        return <VisibleRuns key={id} text={node.text} />;
      case 'code':
        return (
          <code key={id}>
            <VisibleRuns text={node.text} />
          </code>
        );
      case 'bold':
        return <strong key={id}>{drawInline(node.children, sourceUrl, `${id}.`)}</strong>;
      case 'italic':
        return <em key={id}>{drawInline(node.children, sourceUrl, `${id}.`)}</em>;
      case 'strike':
        return <s key={id}>{drawInline(node.children, sourceUrl, `${id}.`)}</s>;
      case 'link':
        // The label is the author's; the address is the page's, and stands beside it (`AddressesShown`).
        return (
          <TextLink data-gh-link="" href={node.href} key={id} title={node.href}>
            {drawInline(node.children, sourceUrl, `${id}.`)}
          </TextLink>
        );
      default:
        // an image
        return (
          <span data-gh-image="" key={id}>
            <span className="text-muted">
              image: {node.alt === '' ? '(no description)' : <VisibleRuns text={node.alt} />}
            </span>
            {sourceUrl !== undefined && (
              <>
                {' '}
                <ExternalLink href={sourceUrl}>Open on GitHub</ExternalLink>
              </>
            )}
          </span>
        );
    }
  });
}

function drawBlocks(blocks: readonly Block[], sourceUrl: string | undefined, key = ''): ReactNode[] {
  return blocks.map((block, index) => {
    const id = `${key}${String(index)}`;
    switch (block.kind) {
      case 'paragraph':
        return (
          <p className="whitespace-pre-wrap" key={id}>
            {drawInline(block.inline, sourceUrl, `${id}.`)}
          </p>
        );
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={`${id}.${String(at)}`}>{drawInline(item, sourceUrl, `${id}.${String(at)}.`)}</li>
        ));
        return block.ordered ? <ol key={id}>{items}</ol> : <ul key={id}>{items}</ul>;
      }
      case 'quote':
        return (
          <blockquote className="border-l-2 border-border-strong pl-sm text-muted" key={id}>
            {drawBlocks(block.blocks, sourceUrl, `${id}.`)}
          </blockquote>
        );
      case 'code':
        return (
          <div className="fy-code" key={id}>
            <pre className="mono overflow-x-auto rounded-control bg-surface-2 p-sm text-meta">
              <code>
                <VisibleRuns text={block.text} />
              </code>
            </pre>
            {/* What is copied is what is seen, each letter nobody sees by its mark. */}
            <CodeCopy text={writtenOut(block.text)} />
          </div>
        );
      default:
        // a rule
        return <hr key={id} />;
    }
  });
}

/** Characters drawn before a long text asks to be opened: a page of many long texts is not drawn whole. */
export const COLLAPSED_CHARS = 1_000;

/**
 * `text` cut to at most `limit` characters, never through the middle of a surrogate pair. The cut can land inside a
 * whitespace-free run (a URL, a `[label](url)`), and a link cut short is a DIFFERENT clickable address, so that run is
 * split off as `run`: it is drawn as plain text, whatever it holds (no guessing where a URL starts), and `body`, the
 * text before it, is read as usual, so a link wholly before the run stays a link.
 */
function head(text: string, limit: number): { readonly body: string; readonly run: string } {
  let cut = text.slice(0, limit);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  // On a boundary already (the next character is whitespace): nothing was cut through.
  if (/\s/u.test(text.charAt(cut.length))) return { body: cut, run: '' };
  const start = cut.search(/\S*$/u);
  return { body: cut.slice(0, start), run: cut.slice(start) };
}

/** A private-use character that is not in `text`: it stands in for the plain-text run while the body is read. */
function stand(text: string): string {
  const used = new Set(text);
  for (let code = 0xe000; code <= 0xf8ff; code += 1) {
    const char = String.fromCharCode(code);
    if (!used.has(char)) return char;
  }
  return ''; // unreachable: a cut text of at most COLLAPSED_CHARS characters cannot hold all 6,400
}

const putInline = (nodes: readonly Inline[], from: string, run: string): readonly Inline[] =>
  nodes.map((node): Inline => {
    switch (node.kind) {
      case 'text':
      case 'code':
        return { ...node, text: node.text.replaceAll(from, run) };
      case 'image':
        return { ...node, alt: node.alt.replaceAll(from, run) };
      default:
        return { ...node, children: putInline(node.children, from, run) };
    }
  });

/** `blocks` with every `from` put back as `run`, as text (pure). */
function putBlocks(blocks: readonly Block[], from: string, run: string): readonly Block[] {
  return blocks.map((block): Block => {
    switch (block.kind) {
      case 'paragraph':
        return { ...block, inline: putInline(block.inline, from, run) };
      case 'list':
        return { ...block, items: block.items.map(item => putInline(item, from, run)) };
      case 'quote':
        return { ...block, blocks: putBlocks(block.blocks, from, run) };
      case 'code':
        return { ...block, text: block.text.replaceAll(from, run) };
      default:
        return block;
    }
  });
}

/** The collapsed head, read: the body as usual, then the cut run as text (the stand-in keeps the run in its place, in its paragraph or list item). */
function collapsed(text: string): readonly Block[] {
  const { body, run } = head(text, COLLAPSED_CHARS);
  if (run === '') return parseVisible(body);
  const mark = stand(body);
  return putBlocks(parseVisible(`${body}${mark}`), mark, run);
}

/**
 * The text up to its last empty line within `limit` that stands in no fence, or `undefined` without one: a cut there goes through no link,
 * no table and no code.
 */
export function cutAtGap(text: string, limit: number): string | undefined {
  let at = 0;
  let gap = 0;
  let fence: string | undefined;
  for (const line of text.slice(0, limit).split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence === undefined) fence = mark;
    else if (mark?.startsWith(fence) === true && line.trim() === mark) fence = undefined;
    if (fence === undefined && line.trim() === '') gap = at;
    at += line.length + 1;
  }
  return gap === 0 ? undefined : text.slice(0, gap);
}

/**
 * THE ONE WAY A STRANGER'S TEXT FROM GITHUB IS DRAWN, a comment's and a file's: read by the chat's own view (tables, code, parts) under the
 * limits for strangers (`ProseProps.strangers`; a diagram and a chart are drawn, as GitHub draws a diagram), each letter nobody sees written out, and drawn by the small inert reader above (`blocks`)
 * until that is there, where it may not draw, and for what it cannot read. No `text`: the small reader alone. `blocks` keep their identity
 * while the text is the same, or it is drawn again.
 */
export function GithubText({
  text,
  blocks,
  sourceUrl,
  demoteHeadings = false,
}: {
  readonly text: string | undefined;
  readonly blocks: readonly Block[];
  readonly sourceUrl?: string | undefined;
  readonly demoteHeadings?: boolean;
}) {
  // `.md` is of the small reader alone: its rules for code and tables would lie over those of the chat's view.
  const strangers = useMemo(
    () => ({ standIn: <div className="md">{drawBlocks(blocks, sourceUrl)}</div> }),
    [blocks, sourceUrl],
  );
  const read = useMemo(() => (text === undefined ? undefined : writtenOut(text)), [text]);
  return read === undefined ? (
    <AddressesShown>{strangers.standIn}</AddressesShown>
  ) : (
    <ProseView demoteHeadings={demoteHeadings} illustrations="diagrams" strangers={strangers} text={read} />
  );
}

/** A comment or a description. A long one is folded until it is asked for. */
export function SafeProse({ text, sourceUrl }: { readonly text: string; readonly sourceUrl: string }) {
  const [open, setOpen] = useState(false);
  const visible = useMemo(() => visibleText(text), [text]);
  const long = visible.length > COLLAPSED_CHARS;
  const cut = long && !open;
  const blocks = useMemo(() => (cut ? collapsed(visible) : parseVisible(visible)), [cut, visible]);
  const read = useMemo(() => (cut ? cutAtGap(visible, COLLAPSED_CHARS) : visible), [cut, visible]);
  return (
    <div className="fy-seg min-w-0 break-words" data-gh-text="">
      <GithubText blocks={blocks} demoteHeadings sourceUrl={sourceUrl} text={read} />
      {cut && (
        <p className="m-0" data-gh-collapsed="">
          <Button onClick={() => setOpen(true)} size="sm" type="button">
            Show all {visible.length.toLocaleString('en-US')} characters
          </Button>
        </p>
      )}
    </div>
  );
}
