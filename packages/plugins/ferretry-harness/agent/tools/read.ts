// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/read.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect/LSP/instruction-reminder/permission code removed; the path goes through
// the fence; an image or PDF is refused in words (this tool host returns text only).
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/read.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import type { Spill } from './truncate';

const DEFAULT_READ_LIMIT = 2000;
const MAX_LINE_LENGTH = 2000;
const MAX_LINE_SUFFIX = `... (line truncated to ${MAX_LINE_LENGTH} chars)`;
const MAX_BYTES = 50 * 1024;
const MAX_BYTES_LABEL = `${MAX_BYTES / 1024} KB`;
const SAMPLE_BYTES = 4096;

const BINARY_EXTENSIONS = new Set(
  '.zip .tar .gz .exe .dll .so .class .jar .war .7z .doc .docx .xls .xlsx .ppt .pptx .odt .ods .odp .bin .dat .obj .o .a .lib .wasm .pyc .pyo'.split(
    ' ',
  ),
);

const schema = z.object({
  filePath: z.string().describe('The absolute path to the file or directory to read'),
  offset: z.number().int().min(0).optional().describe('The line number to start reading from (1-indexed)'),
  limit: z.number().int().min(0).optional().describe('The maximum number of lines to read (defaults to 2000)'),
});

function isBinaryFile(filepath: string, bytes: Uint8Array): boolean {
  if (BINARY_EXTENSIONS.has(extname(filepath).toLowerCase())) return true;
  if (bytes.length === 0) return false;
  let nonPrintable = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32)) nonPrintable++;
  }
  return nonPrintable / bytes.length > 0.3;
}

/** The media type of a picture every wire takes (PNG, JPEG, GIF, WebP), from its first bytes; `undefined` for anything else. */
export function imageMediaType(bytes: Uint8Array): string | undefined {
  if (attachmentKind(bytes) !== 'image') return undefined;
  const first = bytes[0];
  return first === 0x89 ? 'image/png' : first === 0xff ? 'image/jpeg' : first === 0x47 ? 'image/gif' : 'image/webp';
}

/** Image / PDF kind from magic bytes, or undefined. */
function attachmentKind(bytes: Uint8Array): 'image' | 'pdf' | undefined {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image';
  if (
    at(0) === 0x52 &&
    at(1) === 0x49 &&
    at(2) === 0x46 &&
    at(3) === 0x46 &&
    at(8) === 0x57 &&
    at(9) === 0x45 &&
    at(10) === 0x42 &&
    at(11) === 0x50
  )
    return 'image';
  if (at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46) return 'pdf';
  return undefined;
}

async function readSample(path: string, size: number): Promise<Uint8Array> {
  if (size === 0) return new Uint8Array();
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(SAMPLE_BYTES, size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

interface LinesResult {
  readonly raw: readonly string[];
  readonly count: number;
  readonly cut: boolean;
  readonly more: boolean;
  readonly offset: number;
}

async function readLines(
  path: string,
  opts: { readonly limit: number; readonly offset: number },
): Promise<LinesResult> {
  const start = opts.offset - 1;
  const raw: string[] = [];
  const flags = { bytes: 0, count: 0, cut: false, more: false, done: false };
  const decoder = new TextDecoder('utf-8');
  const stream = createReadStream(path);

  /** Returns true when reading should stop. */
  const handle = (text: string): boolean => {
    if (flags.done) return true;
    flags.count += 1;
    if (flags.count <= start) return false;
    if (raw.length >= opts.limit) {
      flags.more = true;
      return false;
    }
    const line = text.length > MAX_LINE_LENGTH ? text.substring(0, MAX_LINE_LENGTH) + MAX_LINE_SUFFIX : text;
    const size = Buffer.byteLength(line, 'utf-8') + (raw.length > 0 ? 1 : 0);
    if (flags.bytes + size <= MAX_BYTES) {
      raw.push(line);
      flags.bytes += size;
      return false;
    }
    flags.cut = true;
    flags.more = true;
    flags.done = true;
    return true;
  };

  let pending = '';
  let stopped = false;
  try {
    for await (const chunk of stream) {
      pending += decoder.decode(chunk as Buffer, { stream: true });
      const carry = pending.endsWith('\r') ? '\r' : '';
      const parts = (carry ? pending.slice(0, -1) : pending).split(/\r\n|\n|\r/);
      pending = (parts.pop() ?? '') + carry;
      for (const part of parts) {
        if (handle(part)) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
  } finally {
    stream.destroy();
  }
  if (!stopped) {
    const parts = (pending + decoder.decode()).split(/\r\n|\n|\r/);
    if (parts[parts.length - 1] === '') parts.pop();
    for (const part of parts) if (handle(part)) break;
  }
  return { raw, count: flags.count, cut: flags.cut, more: flags.more, offset: opts.offset };
}

async function listDirectory(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true });
  const names = await Promise.all(
    entries.map(async entry => {
      if (entry.isDirectory()) return `${entry.name}/`;
      if (!entry.isSymbolicLink()) return entry.name;
      const target = await stat(join(path, entry.name)).catch(() => undefined);
      return target?.isDirectory() ? `${entry.name}/` : entry.name;
    }),
  );
  return names.sort((a, b) => a.localeCompare(b));
}

async function miss(display: string): Promise<never> {
  const dir = dirname(display);
  const base = basename(display).toLowerCase();
  const items = await readdir(dir).catch(() => [] as string[]);
  const near = items
    .filter(item => item.toLowerCase().includes(base) || base.includes(item.toLowerCase()))
    .map(item => join(dir, item))
    .slice(0, 3);
  throw new ToolError(
    near.length > 0
      ? `File not found: ${display}\n\nDid you mean one of these?\n${near.join('\n')}`
      : `File not found: ${display}`,
  );
}

export function readTool(fence: Fence, spill: Spill): Tool {
  return defineTool(
    {
      name: 'read',
      kind: 'read',
      description: DESCRIPTION,
      schema,
      bounds: 'self',
      async run(params) {
        const { display, real } = await fence.resolveRead(params.filePath);
        const info = await stat(real).catch(() => undefined);
        if (!info) return miss(display);

        if (info.isDirectory()) {
          const items = await listDirectory(real);
          const limit = params.limit ?? DEFAULT_READ_LIMIT;
          const offset = params.offset || 1;
          const begin = offset - 1;
          const sliced = items.slice(begin, begin + limit);
          const truncated = begin + sliced.length < items.length;
          return [
            `<path>${display}</path>`,
            '<type>directory</type>',
            '<entries>',
            sliced.join('\n'),
            truncated
              ? `\n(Showing ${sliced.length} of ${items.length} entries. Use 'offset' parameter to read beyond entry ${offset + sliced.length})`
              : `\n(${items.length} entries)`,
            '</entries>',
          ].join('\n');
        }

        const sample = await readSample(real, info.size);
        const attachment = attachmentKind(sample);
        if (attachment) {
          throw new ToolError(
            `Cannot read ${attachment === 'pdf' ? 'PDF' : 'image'} file as text: ${display} (this harness returns text only).`,
          );
        }
        if (isBinaryFile(real, sample)) throw new ToolError(`Cannot read binary file: ${display}`);

        const file = await readLines(real, { limit: params.limit ?? DEFAULT_READ_LIMIT, offset: params.offset || 1 });
        if (file.count < file.offset && !(file.count === 0 && file.offset === 1)) {
          throw new ToolError(`Offset ${file.offset} is out of range for this file (${file.count} lines)`);
        }

        let output = [`<path>${display}</path>`, '<type>file</type>', '<content>\n'].join('\n');
        output += file.raw.map((line, i) => `${i + file.offset}: ${line}`).join('\n');
        const last = file.offset + file.raw.length - 1;
        const next = last + 1;
        if (file.cut) {
          output += `\n\n(Output capped at ${MAX_BYTES_LABEL}. Showing lines ${file.offset}-${last}. Use offset=${next} to continue.)`;
        } else if (file.more) {
          output += `\n\n(Showing lines ${file.offset}-${last} of ${file.count}. Use offset=${next} to continue.)`;
        } else {
          output += `\n\n(End of file - total ${file.count} lines)`;
        }
        return `${output}\n</content>`;
      },
    },
    spill,
  );
}
