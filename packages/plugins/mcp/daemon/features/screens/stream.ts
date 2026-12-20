import { McpProbeFailure } from '../../lib/inventory/check.ts';
import { parseMessage, responseFor } from '../../lib/inventory/json-rpc.ts';

const MAX_UNRELATED = 64;
const MAX_UNRELATED_BYTES = 1024 * 1024;
const MAX_LINE = 4 * 1024 * 1024;

/** One pass over incoming characters. A partial line is assembled once, never rescanned from its start. */
export class ProbeInput {
  #pieces: string[] = [];
  #blocks: string[] = [];
  #size = 0;
  #lastYield = performance.now();
  #event = 'message';
  #data: string[] = [];
  #eventSize = 0;
  constructor(
    private readonly sse: boolean,
    private readonly yieldInput: () => Promise<void>,
  ) {}

  async feed(piece: string, receive: (data: string, event: string) => Promise<void>): Promise<void> {
    let at = 0;
    for (;;) {
      const end = piece.indexOf('\n', at);
      const part = end === -1 ? piece.slice(at) : piece.slice(at, end);
      this.#size += part.length;
      if (this.#size > MAX_LINE) throw new McpProbeFailure('protocol', 'Its answer exceeded the line byte limit.');
      this.#pieces.push(part);
      if (this.#pieces.length >= 256) {
        this.#blocks.push(this.#pieces.join(''));
        this.#pieces = [];
      }
      if (end === -1) break;
      const line = this.#blocks.join('') + this.#pieces.join('');
      this.#pieces = [];
      this.#blocks = [];
      this.#size = 0;
      await this.#line(line.endsWith('\r') ? line.slice(0, -1) : line, receive);
      at = end + 1;
      if (performance.now() - this.#lastYield >= 4) {
        await this.yieldInput();
        this.#lastYield = performance.now();
      }
    }
    // Resolved stream reads can otherwise starve timers on a byte-at-a-time response.
    if (performance.now() - this.#lastYield >= 4) {
      await this.yieldInput();
      this.#lastYield = performance.now();
    }
  }

  async #line(line: string, receive: (data: string, event: string) => Promise<void>): Promise<void> {
    if (!this.sse) {
      if (line.trim() !== '') await receive(line, 'message');
      return;
    }
    if (line === '') {
      if (this.#data.length > 0 || this.#event !== 'message') await receive(this.#data.join('\n'), this.#event);
      this.#event = 'message';
      this.#data = [];
      this.#eventSize = 0;
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /u, '');
    if (field === 'event') this.#event = value;
    else if (field === 'data') {
      this.#eventSize += value.length;
      if (this.#eventSize > MAX_LINE || this.#data.length >= 4096)
        throw new McpProbeFailure('protocol', 'Its answer exceeded the line byte limit.');
      this.#data.push(value);
    }
  }
}

/** Retain only the outstanding response; unrelated traffic is counted and discarded, never rescanned. */
export class ProbeInbox {
  constructor(private readonly yieldInput: () => Promise<void>) {}
  #expected: number | undefined;
  #answer: unknown;
  #unrelated = 0;
  #unrelatedBytes = 0;
  expect(id: number): void {
    this.#expected = id;
    this.#answer = undefined;
  }
  async receive(text: string): Promise<void> {
    const parsed = parseMessage(text);
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (
        typeof message === 'object' &&
        message !== null &&
        !Array.isArray(message) &&
        'id' in message &&
        message.id === this.#expected &&
        this.#expected !== undefined &&
        this.#answer === undefined
      ) {
        this.#answer = message;
      } else {
        this.#unrelated++;
        this.#unrelatedBytes += Buffer.byteLength(JSON.stringify(message) ?? text, 'utf8');
        if (this.#unrelated > MAX_UNRELATED || this.#unrelatedBytes > MAX_UNRELATED_BYTES)
          throw new McpProbeFailure('protocol', 'The server sent too many unrelated messages.');
      }
      await this.yieldInput();
    }
  }
  answer(id: number): Record<string, unknown> | undefined {
    return this.#answer === undefined ? undefined : responseFor([this.#answer], id);
  }
  message(): unknown {
    return this.#answer;
  }
}
