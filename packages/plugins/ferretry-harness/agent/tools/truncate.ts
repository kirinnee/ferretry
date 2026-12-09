// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/truncate.ts —
// MIT, Copyright (c) 2025 opencode. Changes: Effect/agent-permission hooks removed; the spill folder is
// `<FY_AGENT_HOME>/tool-output` (mode 0600, swept after 7 days on the first spill); no Task-tool hint (Ferretry has none).
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Masker } from './mask';

export const MAX_LINES = 2000;
export const MAX_BYTES = 50 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

interface TruncateOptions {
  readonly maxLines?: number;
  readonly maxBytes?: number;
  readonly direction?: 'head' | 'tail';
}

type Bounded =
  | { readonly content: string; readonly truncated: false }
  | { readonly content: string; readonly truncated: true; readonly outputPath: string };

export interface Spill {
  /** Masks every secret value out of `text`: what every tool returns and every spill file holds. */
  mask(text: string): string;
  /** Writes `text` to a fresh file under the spill folder and returns its path. */
  write(text: string): Promise<string>;
  /** Reserves a fresh file path under the spill folder (the folder is created now); the caller writes it. */
  reserve(): string;
  /** Returns `text` unchanged when it fits, else a preview plus a pointer to the saved full output. */
  output(text: string, options?: TruncateOptions): Promise<Bounded>;
  readonly dir: string;
}

export function createSpill(home: string, note?: (text: string) => void, masker?: Masker): Spill {
  const dir = join(home, 'tool-output');
  const mask = (text: string): string => masker?.apply(text) ?? text;
  let swept = false;

  async function sweep(): Promise<void> {
    if (swept) return;
    swept = true;
    const cutoff = Date.now() - RETENTION_MS;
    const entries = await readdir(dir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith('tool_')) continue;
      const file = join(dir, entry);
      const info = await stat(file).catch(() => undefined);
      if (info && info.mtimeMs < cutoff) await rm(file, { force: true }).catch(() => undefined);
    }
  }

  function reserve(): string {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    void sweep();
    const file = join(dir, `tool_${Date.now().toString(36)}${randomBytes(6).toString('hex')}`);
    note?.(`tool output saved to ${file}`);
    return file;
  }

  async function write(text: string): Promise<string> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = reserve();
    await writeFile(file, mask(text), { mode: 0o600 });
    return file;
  }

  async function output(text: string, options: TruncateOptions = {}): Promise<Bounded> {
    const maxLines = options.maxLines ?? MAX_LINES;
    const maxBytes = options.maxBytes ?? MAX_BYTES;
    const direction = options.direction ?? 'head';
    const lines = text.split('\n');
    const totalBytes = Buffer.byteLength(text, 'utf-8');
    if (lines.length <= maxLines && totalBytes <= maxBytes) return { content: text, truncated: false };

    const out: string[] = [];
    let bytes = 0;
    let hitBytes = false;
    if (direction === 'head') {
      for (let i = 0; i < lines.length && i < maxLines; i++) {
        const size = Buffer.byteLength(lines[i] as string, 'utf-8') + (i > 0 ? 1 : 0);
        if (bytes + size > maxBytes) {
          hitBytes = true;
          break;
        }
        out.push(lines[i] as string);
        bytes += size;
      }
    } else {
      for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
        const size = Buffer.byteLength(lines[i] as string, 'utf-8') + (out.length > 0 ? 1 : 0);
        if (bytes + size > maxBytes) {
          hitBytes = true;
          break;
        }
        out.unshift(lines[i] as string);
        bytes += size;
      }
    }

    const removed = hitBytes ? totalBytes - bytes : lines.length - out.length;
    const unit = hitBytes ? 'bytes' : 'lines';
    const preview = out.join('\n');
    const file = await write(text);
    const hint = `The tool call succeeded but the output was truncated. Full output saved to: ${file}\nUse Grep to search the full content or Read with offset/limit to view specific sections.`;
    return {
      content:
        direction === 'head'
          ? `${preview}\n\n...${removed} ${unit} truncated...\n\n${hint}`
          : `...${removed} ${unit} truncated...\n\n${hint}\n\n${preview}`,
      truncated: true,
      outputPath: file,
    };
  }

  return { mask, write, reserve, output, dir };
}
