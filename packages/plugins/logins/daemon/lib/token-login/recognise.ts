/**
 * Reading `claude setup-token`'s terminal output — TWO recognisers and nothing else.
 *
 * ## What the output really looks like (M = measured on this box, claude-code 2.1.327; D = read in the binary)
 *
 * - **M** It needs a TTY. With piped stdio it prints one newline and hangs; under a pty it draws an Ink screen.
 * - **M** Ink positions words with `ESC [ n G` (cursor to column n) instead of spaces, so stripping escapes by DELETING
 *   them glues the words of a sentence together. The normaliser below turns a cursor move into a space.
 * - **M** The sign-in URL is an OSC-8 hyperlink on every wrapped line: the target carries the WHOLE address, the visible
 *   text is cut at the terminal width and continues on the next line.
 * - **D** The token is printed as `Your OAuth token (valid for …):`, then the token on its own line(s), hard-wrapped at the
 *   width, then a blank line and `Store this token securely…`. Not measured: it needs a real sign-in.
 *
 * ## Why two recognisers and nothing else
 *
 * Everything else the child prints is dropped the moment it is read. The URL is published; the token goes to the Vault.
 * Neither is kept here: these functions are pure and hold nothing.
 */

/** The sign-in hosts this flow will publish a link for (the same short list the harness sign-in uses for Claude). */
const TOKEN_LOGIN_HOSTS: readonly string[] = ['claude.com', 'claude.ai', 'anthropic.com'];

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const OSC8_TARGET = /\u001b\]8;[^;\u0007\u001b]*;(https:\/\/[^\u0007\u001b\s]+)(?:\u0007|\u001b\\)/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const OSC_SEQUENCE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
/** A cursor move that stands where a space or a line break was: column, forward, position, down, next/previous line. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const CURSOR_MOVE = /\u001b\[[0-9;]*[GCHfdEFB]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const CSI_SEQUENCE = /\u001b\[[0-9;?<>=]*[ -/]*[@-~]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const SHORT_ESCAPE = /\u001b[()#][0-9A-Za-z]|\u001b[<>=78]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them IS the purpose
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f]/gu;

/**
 * One chunk of pty output as plain lines: hyperlinks removed whole, cursor moves read as a space, every other escape and
 * control character dropped, and `\r` read as a line break.
 */
export function plainLines(raw: string): readonly string[] {
  return (
    raw
      .replaceAll(OSC_SEQUENCE, '')
      .replaceAll(CURSOR_MOVE, ' ')
      .replaceAll(CSI_SEQUENCE, '')
      .replaceAll(SHORT_ESCAPE, '')
      .replaceAll(CONTROL_CHARACTERS, '')
      // `\r\r\n` (a pty turns Ink's own `\r\n` into it) is ONE break; a bare `\r` is one too.
      .split(/\r*\n|\r/u)
      .map(line => line.trim())
  );
}

/** The longest hyperlink target or joined run this reader will consider: a longer one is not a sign-in URL or a token. */
const MAX_RUN = 1_024;
const SENTENCE_TAIL = /[.,;:!?)\]}'"»]+$/u;

function allowedHost(candidate: string): boolean {
  if (!URL.canParse(candidate)) return false;
  const url = new URL(candidate);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false;
  return TOKEN_LOGIN_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

/**
 * Recogniser 1: the sign-in URL. The hyperlink target is preferred (it is the whole address, untouched by wrapping);
 * failing that, the visible text of a wrapped URL is joined line by line. A host outside {@link TOKEN_LOGIN_HOSTS} is
 * never published.
 */
export function signInUrlIn(raw: string): string | undefined {
  for (const match of raw.matchAll(OSC8_TARGET)) {
    const target = match[1];
    if (target !== undefined && target.length <= MAX_RUN && allowedHost(target)) return target;
  }
  const lines = plainLines(raw);
  for (let start = 0; start < lines.length; start += 1) {
    const first = lines[start] ?? '';
    const at = first.indexOf('https://');
    if (at < 0) continue;
    let joined = first.slice(at);
    // A visible run continues while the next line is one unbroken word (no space, not empty).
    for (let next = start + 1; next < lines.length && !joined.includes(' '); next += 1) {
      const line = lines[next] ?? '';
      if (line === '' || line.includes(' ')) break;
      joined += line;
      if (joined.length > MAX_RUN) break;
    }
    const candidate = (joined.split(' ')[0] ?? '').replace(SENTENCE_TAIL, '');
    if (candidate.length <= MAX_RUN && allowedHost(candidate)) return candidate;
  }
  return undefined;
}

/** A Claude Code long-lived token: `sk-ant-oat` then a version, a dash and URL-safe characters. */
const TOKEN_START = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]*$/u;
const TOKEN_WORD = /^[A-Za-z0-9_-]+$/u;
/**
 * A whole token is at least 80 characters (G: a Claude Code token is about 108; the floor is what keeps a half-printed token
 * from being filed as a whole one, and is deliberately well under the real length).
 */
const TOKEN_SHAPE = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{67,}$/u;
const MAX_TOKEN = 512;

/**
 * Recogniser 2: the token. It starts on a line that is nothing but `sk-ant-oat…` characters and continues over the
 * following lines only while each is one unbroken word of token characters (the pty hard-wraps it); a complete blank line or
 * a sentence ends it, and it is read only once ended. Anything that does not then have the whole token shape is not a token.
 */
export function tokenIn(raw: string): string | undefined {
  const lines = plainLines(raw);
  for (let start = 0; start < lines.length; start += 1) {
    const first = lines[start] ?? '';
    if (!TOKEN_START.test(first)) continue;
    let joined = first;
    let next = start + 1;
    for (; next < lines.length; next += 1) {
      const line = lines[next] ?? '';
      if (!TOKEN_WORD.test(line) || joined.length + line.length > MAX_TOKEN) break;
      joined += line;
    }
    // COMPLETE only when a whole line that is NOT part of the token follows it. The last element of `lines` is the text after
    // the last line break, which may still be growing, so it never ends a token: a chunk that stops between the wrapped
    // pieces must not file the first piece as the token.
    if (next < lines.length - 1 && TOKEN_SHAPE.test(joined)) return joined;
  }
  return undefined;
}
