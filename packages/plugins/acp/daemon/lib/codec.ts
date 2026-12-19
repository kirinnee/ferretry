import { err, ok, type Result } from '@ferretry/std';
import { type AgentFrame, AgentFrameSchema, MAX_LINE_BYTES } from '../../contract/index.ts';

/** Why a line from the agent ended the child: fixed words, never the line itself. */
export type FrameFault = 'line_too_long' | 'bad_json' | 'bad_shape';

const NEWLINE = 0x0a;

/**
 * Cuts the agent's stdout into lines. A line is complete at `\n`; a partial one is held until it is. The hold is bounded:
 * bytes past {@link MAX_LINE_BYTES} without a newline are a fault, and nothing past the cap is ever kept.
 */
export class LineSplitter {
  #held: Uint8Array = new Uint8Array(0);
  readonly #decoder = new TextDecoder();

  /** The complete lines in `chunk` (and what was held), or the fault that the cap or the stream broke. */
  push(chunk: Uint8Array): Result<readonly string[], FrameFault> {
    const lines: string[] = [];
    let rest = chunk;
    for (;;) {
      const feed = rest.indexOf(NEWLINE);
      const taken = feed < 0 ? rest.byteLength : feed;
      if (this.#held.byteLength + taken > MAX_LINE_BYTES) return err('line_too_long');
      if (feed < 0) {
        const joined = new Uint8Array(this.#held.byteLength + rest.byteLength);
        joined.set(this.#held);
        joined.set(rest, this.#held.byteLength);
        this.#held = joined;
        return ok(lines);
      }
      const line = new Uint8Array(this.#held.byteLength + taken);
      line.set(this.#held);
      line.set(rest.subarray(0, taken), this.#held.byteLength);
      this.#held = new Uint8Array(0);
      const text = this.#decoder.decode(line);
      if (text.trim() !== '') lines.push(text);
      rest = rest.subarray(feed + 1);
    }
  }
}

/** One line, parsed and checked against the frame schema. The agent is untrusted: a line that is neither is a fault. */
export function decodeFrame(line: string): Result<AgentFrame, FrameFault> {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return err('bad_json');
  }
  const parsed = AgentFrameSchema.safeParse(json);
  return parsed.success ? ok(parsed.data) : err('bad_shape');
}

type Id = string | number;

/** One frame to the agent, one line. */
export const encodeRequest = (id: Id, method: string, params: unknown): string =>
  `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
export const encodeNotification = (method: string, params: unknown): string =>
  `${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`;
export const encodeResult = (id: Id, result: unknown): string => `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`;
export const encodeError = (id: Id, code: number, message: string): string =>
  `${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`;

/** What a frame is, for dispatch. */
export type FrameKind = 'request' | 'notification' | 'response';
export function kindOf(frame: AgentFrame): FrameKind {
  if ('method' in frame) return 'id' in frame && frame.id !== undefined ? 'request' : 'notification';
  return 'response';
}

/** The JSON-RPC and ACP error codes the protocol itself defines (parse, request, method, params, internal, server, auth, not found). */
const PROTOCOL_CODES: ReadonlySet<number> = new Set([-32700, -32600, -32601, -32602, -32603, -32000, -32002]);

/**
 * How an error code the AGENT chose is named in a log or a record: a code the protocol defines as itself, anything else as
 * `other`. An agent picks its own numbers, and one can equal an MCP value Ferretry handed it, so no agent-chosen number is
 * ever written as it came.
 */
export const codeLabel = (code: number): string => (PROTOCOL_CODES.has(code) ? String(code) : 'other');
