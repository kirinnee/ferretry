// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (write_json, save_transcript) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript.
import { closeSync, copyFileSync, fstatSync, mkdirSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelMessage } from '../../../../contract/index.ts';
import { parseTranscript, serializeTranscript } from '../lib/transcript.ts';

export interface SessionLayout {
  /** `<FY_AGENT_HOME>/sessions/<id>` */
  readonly dir: string;
}

export const transcriptPath = (l: SessionLayout): string => join(l.dir, 'transcript.json');
export const stateDir = (l: SessionLayout): string => join(l.dir, '.state');
const lastGoodPath = (l: SessionLayout): string => join(stateDir(l), 'transcript.last_good.json');
export const outputsDir = (l: SessionLayout): string => join(l.dir, 'log', 'outputs');
export const outputPath = (l: SessionLayout, turn: number, call: number): string =>
  join(outputsDir(l), `t${String(turn).padStart(3, '0')}_c${call}.txt`);
const backupPath = (l: SessionLayout, turn: number): string =>
  join(stateDir(l), `transcript.before_compaction_t${String(turn).padStart(3, '0')}.json`);

export function ensureLayout(l: SessionLayout): void {
  mkdirSync(stateDir(l), { recursive: true });
  mkdirSync(outputsDir(l), { recursive: true });
}

/** A `transcript.json` above this is never read into memory: a file the model made enormous would exhaust the agent's slice. */
const TRANSCRIPT_LIMIT_BYTES = 16 * 1024 * 1024;
/** The anchor is one digest; a file past this is not one. */
const ANCHOR_LIMIT_BYTES = 4096;

/** What `transcript.json` is now: gone, its bytes, or too big to load (only its size is known). */
export type RawTranscript =
  | { readonly kind: 'missing' }
  | { readonly kind: 'raw'; readonly raw: string }
  | { readonly kind: 'big'; readonly bytes: number };

const decoder = new TextDecoder('utf-8');

/**
 * A file's text, or why there is none. One open file is measured (fstat) and then read for AT MOST that many bytes, so a
 * file that grows between the two steps (or never ends) cannot be loaded whole; a file over `limit` is not read at all.
 */
function readBounded(path: string, limit: number): RawTranscript {
  try {
    const fd = openSync(path, 'r');
    try {
      const bytes = fstatSync(fd).size;
      if (bytes > limit) return { kind: 'big', bytes };
      const buffer = Buffer.alloc(bytes);
      let got = 0;
      while (got < bytes) {
        const n = readSync(fd, buffer, got, bytes - got, got);
        if (n === 0) break;
        got += n;
      }
      return { kind: 'raw', raw: decoder.decode(buffer.subarray(0, got)) };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { kind: 'missing' };
  }
}

/** `transcript.json` as it is now. The size is looked at first; a file over the limit is not read. */
export const readRaw = (l: SessionLayout): RawTranscript => readBounded(transcriptPath(l), TRANSCRIPT_LIMIT_BYTES);

/** Write the history atomically (temp file, rename); with `good`, the file also becomes the last accepted copy. Returns the bytes written. */
export function writeTranscript(l: SessionLayout, items: readonly ModelMessage[], good: boolean): string {
  ensureLayout(l);
  const raw = serializeTranscript(items);
  const path = transcriptPath(l);
  writeFileSync(`${path}.tmp`, raw);
  renameSync(`${path}.tmp`, path);
  if (good) copyFileSync(path, lastGoodPath(l));
  return raw;
}

export function readLastGood(l: SessionLayout): readonly ModelMessage[] | null {
  const file = readBounded(lastGoodPath(l), TRANSCRIPT_LIMIT_BYTES);
  if (file.kind !== 'raw') return null;
  const parsed = parseTranscript(file.raw);
  return parsed.ok ? parsed.items : null;
}

/** Keep the history as it was before a compaction rewrote it. */
export function writeBackup(l: SessionLayout, turn: number, items: readonly ModelMessage[]): string {
  ensureLayout(l);
  const path = backupPath(l, turn);
  writeFileSync(path, serializeTranscript(items));
  return path;
}

const anchorPath = (l: SessionLayout): string => join(stateDir(l), 'anchor');

/** The fingerprint of the last message the loop had when the file was written (see `resumeTail`). */
export function writeAnchor(l: SessionLayout, digest: string): void {
  ensureLayout(l);
  writeFileSync(anchorPath(l), digest);
}

export function readAnchor(l: SessionLayout): string | null {
  const file = readBounded(anchorPath(l), ANCHOR_LIMIT_BYTES);
  return file.kind === 'raw' ? file.raw.trim() || null : null;
}

/** The history a provider accepted: what a later refusal of an edit goes back to. */
export function writeLastGood(l: SessionLayout, items: readonly ModelMessage[]): void {
  ensureLayout(l);
  writeFileSync(`${lastGoodPath(l)}.tmp`, serializeTranscript(items));
  renameSync(`${lastGoodPath(l)}.tmp`, lastGoodPath(l));
}
