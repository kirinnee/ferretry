/**
 * HOW AN MCP APP'S REFERENCE REACHES THE CHAT through the transcript's text log.
 *
 * The harness records an app as its own entry, and the log shows a tool result as text. So the daemon appends ONE line to the
 * result of an app entry — `[fy-app <base64url of {call, app} JSON>]` — the way a picture rides as `[fy-image …]`. The line is
 * a pointer, never the page: the page is fetched by its hash from the harness's own route. `call` is the ACP call id the app
 * belongs to, and the call's own record carries the same id on a line of its own (`[fy-call <base64url id>]`), so the browser
 * pairs the two by that id and never by guessing which call looks like it.
 *
 * A Ferretry harness's tool RESULT carries the same `[fy-call …]` line, naming the call it answers: the browser attaches the result
 * to the call with that id (a later result for the same id replaces an earlier one, so the `in_progress` update is superseded by
 * the real output), looking across the whole loaded page so a row between call and result never separates them. An app entry carries
 * only its own `[fy-app …]` line.
 *
 * NOTHING A TOOL SAYS CAN WRITE EITHER LINE. Two rules close it, and both are here so they cannot drift:
 *  - the daemon NEUTRALISES any `[fy-app` / `[fy-call` already in a tool's text before it writes its own line, so output from a
 *    tool, an MCP server or a model can never spell a marker;
 *  - the browser takes a marker only from the LAST line of its record, only when it is the ONLY one in that record, and only
 *    when its payload is accepted by the caller's parser (the harness's own strict `AppRef` schema; a plugin contract
 *    may not import another's, so each half hands it in) — anything else is plain text.
 */
const OPENER = '[fy-app';
const CALL_OPENER = '[fy-call';
/** What a stray opener is spelled as: still readable, no longer a marker. */
const NEUTRAL = '[ fy-app';
const CALL_NEUTRAL = '[ fy-call';

/** The text with every marker opener spelled so it cannot be read as a marker. */
export const neutraliseAppMarkers = (text: string): string =>
  text.split(OPENER).join(NEUTRAL).split(CALL_OPENER).join(CALL_NEUTRAL);

/** The longest call id a marker carries (an ACP tool call id is short; a longer one is no id of ours). */
export const MAX_CALL_ID_CHARACTERS = 256;

/** Whether a string is usable as a call id in a marker. */
export const isMarkerCallId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_CALL_ID_CHARACTERS;

const toBase64Url = (text: string): string => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

const fromBase64Url = (payload: string): string | undefined => {
  try {
    const padded = payload.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
  } catch {
    return undefined;
  }
};

/** The one line the daemon appends for an app entry: the call the app belongs to, and the app. */
export const formatAppMarker = (app: object, call: string): string =>
  `${OPENER} ${toBase64Url(JSON.stringify({ app, call }))}]`;

/** The line the daemon appends to a call's own record so a marker can name it. */
export const formatCallMarker = (call: string): string => `${CALL_OPENER} ${toBase64Url(call)}]`;

const LAST_LINE = /^\[fy-app ([A-Za-z0-9_-]+)\]$/u;
const LAST_CALL_LINE = /^\[fy-call ([A-Za-z0-9_-]+)\]$/u;

/**
 * A tool call's text split into what the person reads and the call id it carries. `call` is set only for exactly one marker, on
 * the last line, holding a usable id; every other spelling is returned as the text it was, untouched.
 */
export const splitCallMarker = (text: string): { readonly text: string; readonly call?: string } => {
  if (text.split(CALL_OPENER).length !== 2) return { text };
  const lineStart = text.lastIndexOf('\n') + 1;
  const match = LAST_CALL_LINE.exec(text.slice(lineStart));
  const call = match?.[1] === undefined ? undefined : fromBase64Url(match[1]);
  return isMarkerCallId(call) ? { call, text: text.slice(0, Math.max(0, lineStart - 1)) } : { text };
};

/**
 * A tool result's text split into what the person reads and the app it names. `marked` is set only for exactly one marker, on the
 * last line, whose payload the caller's parser accepts (it gets the whole `{call, app}` object); every other spelling is
 * returned as the text it was, untouched.
 */
export const splitAppMarker = <Ref>(
  text: string,
  parse: (value: unknown) => Ref | undefined,
): { readonly text: string; readonly marked?: Ref } => {
  if (text.split(OPENER).length !== 2) return { text };
  const lineStart = text.lastIndexOf('\n') + 1;
  const match = LAST_LINE.exec(text.slice(lineStart));
  const json = match?.[1] === undefined ? undefined : fromBase64Url(match[1]);
  if (json === undefined) return { text };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { text };
  }
  const marked = parse(parsed);
  return marked === undefined ? { text } : { marked, text: text.slice(0, Math.max(0, lineStart - 1)) };
};
