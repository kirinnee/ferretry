/**
 * HOW AN MCP APP'S REFERENCE REACHES THE CHAT through the transcript's text log.
 *
 * The harness records an app as its own entry, and the log shows a tool result as text. So the daemon appends ONE line to the
 * result of an app entry — `[fy-app <base64url of the AppRef JSON>]` — the way a picture rides as `[fy-image …]`. The line is
 * a pointer, never the page: the page is fetched by its hash from the harness's own route.
 *
 * NOTHING A TOOL SAYS CAN WRITE THAT LINE. Two rules close it, and both are here so they cannot drift:
 *  - the daemon NEUTRALISES any `[fy-app` already in a tool result's text before it writes its own line, so output from a
 *    tool, an MCP server or a model can never spell a marker;
 *  - the browser takes a marker only from the LAST line of a tool-result record, only when it is the ONLY one in that
 *    record, and only when its payload is accepted by the caller's parser (the harness's own strict `AppRef` schema; a plugin contract
 *    may not import another's, so each half hands it in) — anything else is plain text.
 */
const OPENER = '[fy-app';
/** What a stray opener is spelled as: still readable, no longer a marker. */
const NEUTRAL = '[ fy-app';

/** The text with every `[fy-app` spelled so it cannot be read as a marker. */
export const neutraliseAppMarkers = (text: string): string => text.split(OPENER).join(NEUTRAL);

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

/** The one line the daemon appends for an app entry. */
export const formatAppMarker = (app: object): string => `${OPENER} ${toBase64Url(JSON.stringify(app))}]`;

const LAST_LINE = /^\[fy-app ([A-Za-z0-9_-]+)\]$/u;

/**
 * A tool result's text split into what the person reads and the app it names. `app` is set only for exactly one marker, on the
 * last line, whose payload is a valid `AppRef`; every other spelling is returned as the text it was, untouched.
 */
export const splitAppMarker = <Ref>(
  text: string,
  parse: (value: unknown) => Ref | undefined,
): { readonly text: string; readonly app?: Ref } => {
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
  const app = parse(parsed);
  return app === undefined ? { text } : { app, text: text.slice(0, Math.max(0, lineStart - 1)) };
};
