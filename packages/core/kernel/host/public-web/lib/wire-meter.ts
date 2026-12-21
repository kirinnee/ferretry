/** Observe plaintext BEFORE node:http strips transfer framing. Header, chunk-line and trailer storage stays bounded. */
export class HttpWireMeter {
  headerBytes = 0;
  private header: string[] = [];
  private headerTail = 0;
  private line = '';
  private remaining = 0;
  private crlf = 0;
  private phase: 'headers' | 'length' | 'until-close' | 'chunk-line' | 'chunk' | 'chunk-crlf' | 'trailers' | 'done' =
    'headers';

  constructor(
    private readonly maxHeaderBytes: number,
    private readonly charge: (bytes: number) => void,
  ) {}

  read(bytes: Uint8Array): void {
    this.charge(bytes.byteLength); // Includes redirect bodies, all framing, and bytes in this TLS record after headers.
    for (let at = 0; at < bytes.length; ) {
      if (this.phase === 'until-close') return;
      if (this.phase === 'length' || this.phase === 'chunk') {
        const used = Math.min(this.remaining, bytes.length - at);
        at += used;
        this.remaining -= used;
        if (this.remaining === 0) this.phase = this.phase === 'chunk' ? 'chunk-crlf' : 'done';
        continue;
      }
      const byte = bytes[at++] as number;
      if (this.phase === 'headers') {
        this.headerBytes++;
        if (this.headerBytes > this.maxHeaderBytes) throw new Error('header budget exceeded');
        this.header.push(String.fromCharCode(byte));
        this.headerTail = ((this.headerTail << 8) | byte) >>> 0;
        if (this.headerTail === 0x0d0a0d0a) this.headers();
      } else if (this.phase === 'chunk-line') {
        this.line += String.fromCharCode(byte);
        if (this.line.length > 128) throw new Error('chunk extension too large');
        if (this.line.endsWith('\r\n')) {
          const match = /^([0-9a-f]{1,12})(?:;[\x20-\x7e]*)?\r\n$/iu.exec(this.line);
          if (match === null) throw new Error('invalid chunk size');
          this.remaining = Number.parseInt(match[1] as string, 16);
          this.line = '';
          this.phase = this.remaining === 0 ? 'trailers' : 'chunk';
        }
      } else if (this.phase === 'chunk-crlf' || this.phase === 'trailers') {
        if (byte !== (this.crlf === 0 ? 13 : 10)) throw new Error('trailers or invalid transfer framing refused');
        if (++this.crlf === 2) {
          this.crlf = 0;
          this.phase = this.phase === 'trailers' ? 'done' : 'chunk-line';
        }
      } else throw new Error('bytes after HTTP response refused');
    }
  }

  private headers(): void {
    const lines = this.header.join('').slice(0, -4).split('\r\n');
    const status = /^HTTP\/1\.[01] ([2-9][0-9]{2})(?: [\x20-\x7e]*)?$/u.exec(lines.shift() ?? '');
    if (status === null) throw new Error('informational or invalid status refused');
    const fields = new Map<string, string>();
    for (const line of lines) {
      const match = /^([!#$%&'*+.^_`|~0-9a-z-]+):[\t ]*([^\r\n]*)$/iu.exec(line);
      if (match === null) throw new Error('invalid header refused');
      const key = (match[1] as string).toLowerCase();
      if (fields.has(key) && ['content-length', 'transfer-encoding', 'trailer'].includes(key))
        throw new Error('ambiguous transfer headers refused');
      fields.set(key, (match[2] as string).trim());
    }
    if (fields.has('trailer')) throw new Error('trailers refused');
    const transfer = fields.get('transfer-encoding');
    const length = fields.get('content-length');
    if (transfer !== undefined) {
      if (transfer.toLowerCase() !== 'chunked' || length !== undefined) throw new Error('invalid transfer encoding');
      this.phase = 'chunk-line';
    } else if (length !== undefined) {
      if (!/^[0-9]+$/u.test(length) || !Number.isSafeInteger(Number(length))) throw new Error('invalid body length');
      this.remaining = Number(length);
      this.phase = this.remaining === 0 ? 'done' : 'length';
    } else this.phase = 'until-close';
    if (status[1] === '204' || status[1] === '304') this.phase = 'done';
    this.header = []; // Do not retain a server's headers after deciding the framing.
  }
}
