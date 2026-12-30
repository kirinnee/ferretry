import { contentOf, jsonSpellingsOf } from './keyed-matcher.ts';

/** File verdicts scan encoded needles, never allocate decoded copies of a potentially 32 MiB file. */
export function encodedValuesIn(
  bytes: Uint8Array,
  values: readonly string[],
  minimumValueLength = 0,
  wideOnly = false,
): boolean {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const value of new Set(values)) {
    if (value === '' || value.length < minimumValueLength) continue;
    const encodings = wideOnly
      ? (['utf16le', 'utf16be'] as const)
      : (['utf8', 'latin1', 'utf16le', 'utf16be'] as const);
    for (const encoding of encodings) {
      // Buffer's latin1 encoder truncates Unicode: only inspect lossless spellings.
      if (encoding === 'latin1' && [...value].some(char => char.charCodeAt(0) > 255)) continue;
      const encode = (text: string): Buffer => {
        const encoded = Buffer.from(text, encoding === 'utf16be' ? 'utf16le' : encoding);
        return encoding === 'utf16be' ? encoded.swap16() : encoded;
      };
      if (buffer.indexOf(encode(value)) !== -1) return true;
      if (jsonSpellingsOf(value).some(spelled => buffer.indexOf(encode(spelled)) !== -1)) return true;
      if (value.includes('\n') && mixedBreaksIn(buffer, value, encode)) return true;
      // The line projection supplies a final line break even at EOF; preserve its trailing-CR/LF coverage.
      const content = contentOf(value);
      if (
        content !== '' &&
        content !== value &&
        (buffer.indexOf(encode(content)) !== -1 || (content.includes('\n') && mixedBreaksIn(buffer, content, encode)))
      )
        return true;
      // A registered replacement character can also match malformed input in the original decoded scan.
      if (value.includes('\uFFFD') && encoding !== 'latin1') {
        const decoder = new TextDecoder(
          encoding === 'utf8' ? 'utf-8' : encoding === 'utf16be' ? 'utf-16be' : 'utf-16le',
          { ignoreBOM: true },
        );
        for (const offset of encoding === 'utf8' ? [0] : [0, 1]) {
          const decoded = decoder.decode(bytes.subarray(offset));
          if (
            [decoded, lfOf(decoded), lfOf(decoded).split('\n').join('\r\n')].some(
              text => text.includes(value) || (content !== value && text.includes(content)),
            )
          )
            return true;
        }
      }
    }
  }
  return false;
}

/** The text with every CRLF as an LF. */
const lfOf = (text: string): string => text.split('\r\n').join('\n');

/** Accept mixed LF/CRLF without exponentially many spellings or decoding the whole file. */
function mixedBreaksIn(bytes: Buffer, value: string, encode: (text: string) => Buffer): boolean {
  // Each line but the last ends in LF, with a CR before it or not.
  const lines = value.split('\n');
  const last = lines.length - 1;
  const parts = lines.map((line, index) => encode(index < last && line.endsWith('\r') ? line.slice(0, -1) : line));
  const breaks = lines.slice(0, last).map(line => (line.endsWith('\r') ? '\r\n' : '\n'));
  const lf = encode('\n');
  const crlf = encode('\r\n');
  const doubled = encode('\r\r\n');
  const leadingBreak = parts[0]?.length === 0;
  // A leading separator always ends in LF. Anchor there (and include its following content),
  // rather than indexOf(empty), which visits every byte even in a file without any line breaks.
  // Starting at LF also covers CRLF and CR CR LF: there is no preceding content to constrain them.
  const first = leadingBreak ? Buffer.concat([lf, parts[1] ?? Buffer.alloc(0)]) : (parts[0] ?? lf);
  const nextPart = leadingBreak ? 2 : 1;
  for (let start = bytes.indexOf(first); start !== -1; start = bytes.indexOf(first, start + 1)) {
    let at = start + first.length;
    let matched = true;
    for (let index = nextPart; index < parts.length; index++) {
      const part = parts[index] as Buffer;
      // A stored CRLF can also match the LF look of a file containing CR CR LF.
      const separator =
        breaks[index - 1] === '\r\n' && bytes.subarray(at, at + doubled.length).equals(doubled)
          ? doubled
          : bytes.subarray(at, at + crlf.length).equals(crlf)
            ? crlf
            : lf;
      if (!bytes.subarray(at, at + separator.length).equals(separator)) {
        matched = false;
        break;
      }
      at += separator.length;
      if (!bytes.subarray(at, at + part.length).equals(part)) {
        matched = false;
        break;
      }
      at += part.length;
    }
    if (matched) return true;
  }
  return false;
}
