import { deflateRawSync } from 'node:zlib';

/** A zip file written by hand (a stored entry, a deflated one, and the central directory), so no zip tool is assumed. */
export function zip(
  entries: readonly { name: string; bytes: Uint8Array; deflate?: boolean; lie?: number }[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (value: number): number[] => [value & 0xff, (value >> 8) & 0xff];
  const u32 = (value: number): number[] => [...u16(value & 0xffff), ...u16(value >>> 16)];
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const packed = entry.deflate === true ? new Uint8Array(deflateRawSync(entry.bytes)) : entry.bytes;
    const method = entry.deflate === true ? 8 : 0;
    const size = entry.bytes.byteLength + (entry.lie ?? 0);
    const local = Uint8Array.from([
      ...u32(0x04034b50),
      ...u16(20),
      ...u16(0),
      ...u16(method),
      ...u16(0),
      ...u16(0),
      ...u32(0),
      ...u32(packed.byteLength),
      ...u32(size),
      ...u16(name.byteLength),
      ...u16(0),
    ]);
    parts.push(local, name, packed);
    central.push(
      Uint8Array.from([
        ...u32(0x02014b50),
        ...u16(20),
        ...u16(20),
        ...u16(0),
        ...u16(method),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(packed.byteLength),
        ...u32(size),
        ...u16(name.byteLength),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(offset),
      ]),
      name,
    );
    offset += local.byteLength + name.byteLength + packed.byteLength;
  }
  const directory = central.reduce((sum, part) => sum + part.byteLength, 0);
  const end = Uint8Array.from([
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(directory),
    ...u32(offset),
    ...u16(0),
  ]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}
