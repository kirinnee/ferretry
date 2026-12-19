// The search engine behind grep and glob. Argument sets are the ones of anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357
// :packages/core/src/ripgrep.ts (glob/grep) — MIT, Copyright (c) 2025 opencode. Changes: plain child_process instead of
// Effect streams; `rg` is looked up on PATH (or `StrictToolContext.ripgrep`) because the fy binary does not bundle it; when it
// is missing a small JavaScript walker answers instead (no .gitignore support, JS regex syntax) and the result says so.
import { spawn } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ToolError } from './errors';

interface GrepRow {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface Searcher {
  glob(cwd: string, pattern: string, limit: number, signal: AbortSignal): Promise<string[]>;
  grep(
    cwd: string,
    options: { readonly pattern: string; readonly include?: string; readonly file?: string; readonly limit: number },
    signal: AbortSignal,
  ): Promise<GrepRow[]>;
  readonly engine: 'ripgrep' | 'fallback';
}

const MAX_LINE_TEXT = 2000;
const MAX_ERROR = 8 * 1024;

const clip = (text: string): string =>
  text.length > MAX_LINE_TEXT ? `${text.slice(0, MAX_LINE_TEXT).replace(/[\uD800-\uDBFF]$/, '')}...` : text;
const relativeName = (name: string): string =>
  name
    .replace(/^(?:\.[\\/])+/u, '')
    .replace(/^[\\/]+/u, '')
    .replaceAll('\\', '/');

interface RgResult {
  readonly lines: string[];
  readonly code: number | null;
  readonly stderr: string;
  readonly capped: boolean;
}

function runRg(
  rg: string,
  args: string[],
  cwd: string,
  limit: number,
  signal: AbortSignal,
  counts: (line: string) => boolean = () => true,
): Promise<RgResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(rg, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const lines: string[] = [];
    let counted = 0;
    let stderr = '';
    let capped = false;
    const abort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', abort, { once: true });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_ERROR) stderr += chunk.toString('utf8');
    });
    const reader = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
    reader.on('line', line => {
      if (line.length === 0 || capped) return;
      lines.push(line);
      if (counts(line)) counted++;
      if (counted > limit) {
        capped = true;
        child.kill('SIGKILL');
      }
    });
    child.on('error', error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    child.on('close', code => {
      signal.removeEventListener('abort', abort);
      reader.close();
      resolve({ lines, code, stderr, capped });
    });
  });
}

function ripgrepSearcher(rg: string): Searcher {
  return {
    engine: 'ripgrep',
    async glob(cwd, pattern, limit, signal) {
      const result = await runRg(
        rg,
        ['--no-config', '--files', `--glob=${pattern}`, '--glob=!**/.git/**', '.'],
        cwd,
        limit,
        signal,
      );
      if (!result.capped && result.code !== 0 && result.code !== 1 && result.code !== 2) {
        throw new ToolError(result.stderr.trim() || `ripgrep failed with code ${result.code}`);
      }
      return result.lines.slice(0, limit).map(relativeName);
    },
    async grep(cwd, options, signal) {
      const args = ['--no-config', '--json', '--hidden', '--no-messages'];
      if (options.include) args.push(`--glob=${options.include}`);
      args.push('--glob=!**/.git/**', '--', options.pattern, options.file ?? '.');
      // ripgrep's JSON stream also carries begin/end/summary records: only "match" records count against the limit
      const result = await runRg(rg, args, cwd, options.limit, signal, line => line.startsWith('{"type":"match"'));
      if (!result.capped && result.code === 2 && /regex parse error|error parsing regex/.test(result.stderr)) {
        throw new ToolError(`Invalid regex pattern: ${result.stderr.trim()}`);
      }
      if (!result.capped && result.code !== 0 && result.code !== 1 && result.code !== 2) {
        throw new ToolError(result.stderr.trim() || `ripgrep failed with code ${result.code}`);
      }
      const rows: GrepRow[] = [];
      for (const raw of result.lines) {
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          continue;
        }
        const record = json as {
          type?: string;
          data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number };
        };
        if (record.type !== 'match' || !record.data) continue;
        const { path, lines, line_number } = record.data;
        if (typeof path?.text !== 'string' || typeof lines?.text !== 'string' || typeof line_number !== 'number')
          continue;
        rows.push({ path: relativeName(path.text), line: line_number, text: clip(lines.text.replace(/\r?\n$/, '')) });
        if (rows.length >= options.limit) break;
      }
      return rows;
    },
  };
}

// --- fallback ----------------------------------------------------------------------------------------------------

const withDepth = (pattern: string): string => (pattern.includes('/') ? pattern : `**/${pattern}`);

async function* walk(root: string, dir = ''): AsyncGenerator<string> {
  let entries: Dirent[];
  try {
    entries = await readdir(join(root, dir), { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walk(root, rel);
    else if (entry.isFile()) yield rel; // symlinks are neither: never followed
  }
}

function fallbackSearcher(): Searcher {
  return {
    engine: 'fallback',
    async glob(cwd, pattern, limit, signal) {
      const matcher = new Bun.Glob(withDepth(pattern));
      const out: string[] = [];
      for await (const file of walk(cwd)) {
        if (signal.aborted) break;
        if (file.split('/').some(part => part.startsWith('.'))) continue; // rg hides dotfiles by default
        if (matcher.match(file)) out.push(file);
        if (out.length >= limit) break;
      }
      return out;
    },
    async grep(cwd, options, signal) {
      let regex: RegExp;
      try {
        regex = new RegExp(options.pattern);
      } catch (error) {
        throw new ToolError(`Invalid regex pattern: ${(error as Error).message}`);
      }
      const include = options.include ? new Bun.Glob(withDepth(options.include)) : undefined;
      const rows: GrepRow[] = [];
      const files: AsyncIterable<string> | string[] = options.file ? [options.file] : walk(cwd);
      for await (const file of files) {
        if (signal.aborted || rows.length >= options.limit) break;
        if (include && !include.match(file)) continue;
        const info = await stat(join(cwd, file)).catch(() => undefined);
        if (!info?.isFile() || info.size > 4 * 1024 * 1024) continue;
        const bytes = await readFile(join(cwd, file)).catch(() => undefined);
        if (!bytes || bytes.subarray(0, 4096).includes(0)) continue;
        const lines = bytes.toString('utf8').split(/\r?\n/);
        for (const [index, text] of lines.entries()) {
          if (regex.test(text)) rows.push({ path: file, line: index + 1, text: clip(text) });
          if (rows.length >= options.limit) break;
        }
      }
      return rows;
    },
  };
}

export function createSearcher(rg: string | false | undefined): Searcher {
  const found = rg === false ? undefined : (rg ?? Bun.which('rg') ?? undefined);
  return found ? ripgrepSearcher(found) : fallbackSearcher();
}
