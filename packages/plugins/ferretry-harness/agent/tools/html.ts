// HTML → text and HTML → markdown for webfetch. Ferretry-owned: upstream OpenCode (anomalyco/opencode@f4e363c, tool/webfetch.ts,
// MIT, Copyright (c) 2025 opencode) uses `htmlparser2` and `turndown`; this repo carries neither, so a small tokenizer
// covers the same job with the same options (atx headings, `---` rules, `-` bullets, fenced code, `*` emphasis; script,
// style, meta and link removed). It is not a general HTML parser and does not need to be: the output is read by a model.

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!(?:doctype|DOCTYPE)[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g;

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1]?.toLowerCase() === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED[body.toLowerCase()] ?? match;
  });
}

function attribute(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined ? undefined : decodeEntities(value);
}

const BLOCK = new Set(
  'address article aside blockquote body dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html li main nav ol p pre section summary table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
const SKIP_TEXT = new Set(['script', 'style', 'noscript', 'iframe', 'object', 'embed']);
const SKIP_MARKDOWN = new Set(['script', 'style', 'meta', 'link']);

interface Tok {
  readonly kind: 'open' | 'close' | 'text';
  readonly name: string;
  readonly attrs: string;
  readonly selfClosing: boolean;
  readonly text: string;
}

function* tokens(html: string): Generator<Tok> {
  for (const match of html.matchAll(TOKEN)) {
    const raw = match[0];
    if (raw.startsWith('<!') || raw === '<') continue;
    if (match[2] === undefined) {
      yield { kind: 'text', name: '', attrs: '', selfClosing: false, text: raw };
      continue;
    }
    const name = match[2].toLowerCase();
    const attrs = match[3] ?? '';
    yield {
      kind: match[1] ? 'close' : 'open',
      name,
      attrs,
      selfClosing: attrs.trimEnd().endsWith('/') || ['br', 'hr', 'img', 'meta', 'link', 'input', 'wbr'].includes(name),
      text: '',
    };
  }
}

export function extractTextFromHtml(html: string): string {
  let text = '';
  let skipDepth = 0;
  for (const tok of tokens(html)) {
    if (tok.kind === 'open') {
      if (skipDepth > 0 || SKIP_TEXT.has(tok.name)) {
        if (!tok.selfClosing) skipDepth++;
      } else if (tok.name === 'br') text += '\n';
    } else if (tok.kind === 'close') {
      if (skipDepth > 0) skipDepth--;
      else if (BLOCK.has(tok.name)) text += '\n';
    } else if (skipDepth === 0) {
      text += decodeEntities(tok.text);
    }
  }
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Frame {
  readonly name: string;
  readonly href?: string;
  ordered?: boolean;
  index: number;
}

export function convertHtmlToMarkdown(html: string): string {
  let out = '';
  let skipDepth = 0;
  let skipName = '';
  const lists: Frame[] = [];
  let anchors: Array<{ href: string; start: number }> = [];
  let preDepth = 0;
  let quote = 0;

  const ensureBlank = () => {
    if (out.length === 0) return;
    out = out.replace(/[ \t]+$/, '');
    if (!out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
  };
  const ensureNewline = () => {
    out = out.replace(/[ \t]+$/, '');
    if (out.length > 0 && !out.endsWith('\n')) out += '\n';
  };
  const prefix = () => (quote > 0 && out.endsWith('\n') ? '> '.repeat(quote) : '');

  for (const tok of tokens(html)) {
    if (skipDepth > 0) {
      if (tok.kind === 'open' && tok.name === skipName && !tok.selfClosing) skipDepth++;
      else if (tok.kind === 'close' && tok.name === skipName) skipDepth--;
      continue;
    }
    if (tok.kind === 'text') {
      const decoded = decodeEntities(tok.text);
      if (preDepth > 0) out += decoded;
      else {
        const collapsed = decoded.replace(/\s+/g, ' ');
        if (collapsed.trim().length === 0 && (out.endsWith('\n') || out.length === 0)) continue;
        out += (out.endsWith('\n') || out.length === 0 ? collapsed.trimStart() : collapsed).replace(/^/, prefix());
      }
      continue;
    }
    const { name } = tok;
    if (tok.kind === 'open' && SKIP_MARKDOWN.has(name)) {
      if (!tok.selfClosing) {
        skipDepth = 1;
        skipName = name;
      }
      continue;
    }
    if (tok.kind === 'open') {
      if (/^h[1-6]$/.test(name)) {
        ensureBlank();
        out += `${'#'.repeat(Number(name[1]))} `;
      } else if (
        name === 'p' ||
        name === 'div' ||
        name === 'section' ||
        name === 'article' ||
        name === 'table' ||
        name === 'figure'
      )
        ensureBlank();
      else if (name === 'br') out += '  \n';
      else if (name === 'hr') {
        ensureBlank();
        out += '---\n\n';
      } else if (name === 'ul' || name === 'ol') {
        if (lists.length === 0) ensureBlank();
        else ensureNewline();
        lists.push({ name, ordered: name === 'ol', index: 0 });
      } else if (name === 'li') {
        ensureNewline();
        const top = lists[lists.length - 1];
        if (top) top.index++;
        out += `${'    '.repeat(Math.max(0, lists.length - 1))}${top?.ordered ? `${top.index}.  ` : '-   '}`;
      } else if (name === 'a') anchors.push({ href: attribute(tok.attrs, 'href') ?? '', start: out.length });
      else if (name === 'strong' || name === 'b') out += '**';
      else if (name === 'em' || name === 'i') out += '*';
      else if (name === 'code' && preDepth === 0) out += '`';
      else if (name === 'pre') {
        ensureBlank();
        out += '```\n';
        preDepth++;
      } else if (name === 'blockquote') {
        ensureBlank();
        quote++;
      } else if (name === 'img') {
        const src = attribute(tok.attrs, 'src');
        if (src) out += `![${attribute(tok.attrs, 'alt') ?? ''}](${src})`;
      } else if (name === 'tr') ensureNewline();
      else if (name === 'td' || name === 'th') out += out.endsWith('\n') || out.length === 0 ? '' : ' | ';
      continue;
    }
    // close
    if (
      /^h[1-6]$/.test(name) ||
      name === 'p' ||
      name === 'div' ||
      name === 'section' ||
      name === 'article' ||
      name === 'table' ||
      name === 'figure'
    )
      ensureBlank();
    else if (name === 'ul' || name === 'ol') {
      lists.pop();
      if (lists.length === 0) ensureBlank();
    } else if (name === 'li') ensureNewline();
    else if (name === 'a') {
      const anchor = anchors.pop();
      if (anchor?.href) {
        const label = out.slice(anchor.start);
        out = `${out.slice(0, anchor.start)}[${label.trim()}](${anchor.href})`;
      }
    } else if (name === 'strong' || name === 'b') out += '**';
    else if (name === 'em' || name === 'i') out += '*';
    else if (name === 'code' && preDepth === 0) out += '`';
    else if (name === 'pre') {
      preDepth = Math.max(0, preDepth - 1);
      ensureNewline();
      out += '```\n\n';
    } else if (name === 'blockquote') {
      quote = Math.max(0, quote - 1);
      ensureBlank();
    } else if (name === 'tr') ensureNewline();
  }
  anchors = [];
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
