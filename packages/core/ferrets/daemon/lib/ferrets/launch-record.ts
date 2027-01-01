import type { Instant } from '@ferretry/std';
import type { InstructionEntry } from '@ferretry/kernel/contract';
import {
  LAUNCH_RECORD_MAX_ENTRIES,
  LAUNCH_RECORD_NAME_MAX,
  LAUNCH_RECORD_SOURCE_MAX,
  type LaunchPart,
  type LaunchRecord,
  type LaunchRecordEntry,
} from '../../../contract/index.ts';
import { instructionDigest } from '../session/peers/fleet.ts';

/** The instruction files a launch looks for at the root of the work folder, and how large each is (absent: not there). */
export const LAUNCH_INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md'] as const;

/** A file the launch found: its name and size in bytes. */
export interface LaunchFileSize {
  readonly name: string;
  readonly bytes: number;
}

const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');
const cut = (text: string, max: number): string => text.slice(0, max);

/** The part's size as JSON, or `null` for a value JSON cannot state. */
function jsonBytes(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : utf8(text);
  } catch {
    return null;
  }
}

/**
 * What one launch loaded, as names and sizes: its instruction sections, the MCP servers and skills the launch parts name,
 * the instruction files found in the work folder and the opening brief. Pure; reads nothing and keeps no text.
 *
 * An MCP server's size is that of its CONFIGURATION (what the launch handed the harness), never its tool list, which only
 * the harness learns; a skill carries no size because the harness materializes it from a shared folder.
 *
 * Ferretry's own rules carry a fingerprint too, so a running ferret can be told when they are reworded (`./changed-rules.ts`).
 */
export function launchRecordOf(input: {
  readonly at: Instant;
  readonly instructions: readonly InstructionEntry[];
  readonly parts: readonly LaunchPart[];
  readonly files: readonly LaunchFileSize[];
  readonly prompt: string | undefined;
}): LaunchRecord {
  const entries: LaunchRecordEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: LaunchRecordEntry): void => {
    const key = `${entry.kind}\u0000${entry.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };
  for (const section of input.instructions)
    add({
      kind: 'instruction',
      name: cut(section.id, LAUNCH_RECORD_NAME_MAX),
      bytes: utf8(section.text),
      digest: instructionDigest(section.text),
    });
  for (const part of input.parts) {
    if (part.kind === 'mcp')
      add({ kind: 'mcp', name: cut(part.name, LAUNCH_RECORD_NAME_MAX), bytes: jsonBytes(part.config) });
    else if (part.kind === 'skill')
      add({
        kind: 'skill',
        name: cut(part.name, LAUNCH_RECORD_NAME_MAX),
        ...(part.path === undefined ? {} : { source: cut(String(part.path), LAUNCH_RECORD_SOURCE_MAX) }),
        bytes: null,
      });
    else if (part.kind === 'instruction')
      add({
        kind: 'instruction',
        name: cut(part.id, LAUNCH_RECORD_NAME_MAX),
        bytes: utf8(part.text),
        ...(part.rule === undefined ? {} : { digest: instructionDigest(part.rule) }),
      });
  }
  for (const file of input.files)
    add({
      kind: 'instruction-file',
      name: cut(file.name, LAUNCH_RECORD_NAME_MAX),
      source: cut(file.name, LAUNCH_RECORD_SOURCE_MAX),
      bytes: file.bytes,
    });
  if (input.prompt !== undefined && input.prompt !== '')
    add({ kind: 'brief', name: 'Assigned task', bytes: utf8(input.prompt) });
  return { at: input.at, entries: entries.slice(0, LAUNCH_RECORD_MAX_ENTRIES) };
}
