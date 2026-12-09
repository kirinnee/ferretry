// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (write_json, save_transcript) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

/** The bytes of `transcript.json` as they are now, or null when the file is gone. */
export function readRaw(l: SessionLayout): string | null {
  try {
    return readFileSync(transcriptPath(l), 'utf8');
  } catch {
    return null;
  }
}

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
  if (!existsSync(lastGoodPath(l))) return null;
  const parsed = parseTranscript(readFileSync(lastGoodPath(l), 'utf8'));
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
  try {
    return readFileSync(anchorPath(l), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** The history a provider accepted: what a later refusal of an edit goes back to. */
export function writeLastGood(l: SessionLayout, items: readonly ModelMessage[]): void {
  ensureLayout(l);
  writeFileSync(`${lastGoodPath(l)}.tmp`, serializeTranscript(items));
  renameSync(`${lastGoodPath(l)}.tmp`, lastGoodPath(l));
}
