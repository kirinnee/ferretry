/**
 * WHICH CALLS OF A ROW MAY HAVE CHANGED A CONFIGURATION FILE without `fy setting set`: the config tool (`config_write`), an
 * editor's call on the file, or a shell command that names it. A NAME IS ONLY A HINT. What changed, when and through which door
 * is the daemon's to say (`changed` of `GET /v1/config/file`); a row draws a card only when that fits it ({@link changeOfWrite}).
 */
import type { SettingHere } from '@ferretry/app';
import { settingInFile } from '@ferretry/kernel/manifest';
import { shellCommandOf } from '../chat/peer-delivery.ts';
import type { ToolCall, TranscriptEntry } from '../chat/transcript-entries.ts';
import {
  type ChangedSetting,
  type ComputerChange,
  computerChanges,
  type ReadFile,
  takesWord,
} from './computer-lines.ts';

export interface FileWrite {
  readonly key: string;
  readonly file: string;
  /** When the call began, epoch ms. */
  readonly from: number;
  /** It went through the ferret's own config door, which names the ferret; anything else is found in the file later. */
  readonly door: boolean;
}

/** How long after its start a call may still be what changed the file: it may have waited for a permission. */
const LONGEST_CALL_MS = 10 * 60_000;

/** A command that only looks: one program of these, and nothing after it that could write. */
const LOOKS = /^\s*(?:cat|head|tail|less|more|rg|grep|ls|stat|wc|diff)\s[^>|;&\n]*$/u;
const DOOR = /config_write$/u;
const EDITS: ReadonlySet<string> = new Set(['edit', 'multiedit', 'write', 'apply_patch', 'patch']);
const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: *(.+)$/gmu;

const strings = (input: unknown): Readonly<Record<string, unknown>> =>
  input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};

/** The text of a call in which a file's name would mean a write; `undefined` for a call that writes no file. */
const placesOf = (call: ToolCall): string | undefined => {
  const name = (call.use.name ?? '').toLowerCase();
  const script = shellCommandOf(call);
  if (script !== undefined) return LOOKS.test(script) ? undefined : script;
  const fields = strings(call.use.input);
  if (DOOR.test(name)) return typeof fields['path'] === 'string' ? fields['path'] : undefined;
  if (!EDITS.has(name)) return undefined;
  const patch = [call.use.input, fields['input'], fields['patch']].find(each => typeof each === 'string');
  if (typeof patch === 'string') return [...patch.matchAll(PATCHED)].map(found => found[1]).join('\n');
  const path = [fields['file_path'], fields['filePath'], fields['path']].find(each => typeof each === 'string');
  // An editor names a whole path: a `packs.yaml` of some project is another file.
  return typeof path === 'string' && /(?:^|\/)config\/[^/]+$/u.test(path) ? path : undefined;
};

/** Whether a row holds any call that writes files: only then is it worth asking which settings there are. */
export const mayWriteFiles = (entry: Pick<TranscriptEntry, 'kind' | 'sent' | 'tools'>): boolean =>
  entry.kind === 'tool' &&
  entry.sent === undefined &&
  (entry.tools ?? []).some(call => /\.yaml/u.test(placesOf(call) ?? ''));

const names = (places: string, file: string): boolean =>
  places.split(/[\s"'`=()<>|;&]+/u).some(word => word === file || word.endsWith(`/${file}`));

/** The writes of a row, one for each file that holds a declared setting; none for a file `fy setting set` changed there. */
export function fileWritesOf(
  entry: Pick<TranscriptEntry, 'kind' | 'sent' | 'tools' | 'at'>,
  settings: readonly SettingHere[],
): readonly FileWrite[] {
  if (entry.kind !== 'tool' || entry.sent !== undefined) return [];
  const files = [...new Set(settings.flatMap(({ decl }) => decl.stored?.file ?? []))];
  const found = (entry.tools ?? []).flatMap((call): readonly FileWrite[] => {
    const places = call.orphanResult === true || call.result?.isError === true ? undefined : placesOf(call);
    const from = Date.parse(call.ts ?? '') || entry.at;
    if (places === undefined || from === undefined) return [];
    const door = DOOR.test((call.use.name ?? '').toLowerCase());
    return files
      .filter(file => names(places, file))
      .map(file => ({ key: `${call.callId ?? call.key}#file:${file}`, file, from, door }));
  });
  if (found.length === 0) return found;
  const said = new Set(computerChanges(entry, settings).map(change => change.file));
  return found.filter(write => !said.has(write.file));
}

/** What the daemon says of the last change of `write.file`, as a card of this row; `undefined` when it is not this row's. */
export function changeOfWrite(
  write: FileWrite,
  ferret: string,
  settings: readonly SettingHere[],
  { root, state, changed }: ReadFile,
): ComputerChange | undefined {
  if (changed === undefined || state !== 'ok') return undefined;
  const at = Date.parse(changed.at);
  if (!(at >= write.from && at <= write.from + LONGEST_CALL_MS)) return undefined;
  if (write.door ? changed.ferret !== ferret : changed.found !== true) return undefined;
  const moved = changed.settings.flatMap(({ name, before }): readonly ChangedSetting[] => {
    const here = settings.find(({ decl }) => decl.name === name && decl.stored?.file === write.file);
    if (here === undefined) return [];
    const { value, absent } = settingInFile(here.decl, root);
    if (value === undefined && !absent) return [];
    const old = before === null || (before !== undefined && takesWord(here.decl, before)) ? before : undefined;
    return [{ here, value, old, ...(value === undefined ? { gone: true } : {}) }];
  });
  if (moved.length === 0) return undefined;
  return {
    key: `${write.key}@${changed.at}`,
    file: write.file,
    settings: moved,
    ...(changed.found === true ? { found: true } : {}),
  };
}

const writes = new Map<string, Set<number>>();
const listeners = new Set<() => void>();
const keyOf = (ferret: string, file: string): string => `${ferret}\u0000${file}`;

/**
 * Every row of a chat says which file it may have written and when. Of two rows that both could be the cause, the later one
 * is: a row knows only itself. A time once said stays said when its row leaves the screen, as in `newest-card.ts`.
 */
export function noteWrite(ferret: string, { file, from }: Pick<FileWrite, 'file' | 'from'>): void {
  const known = writes.get(keyOf(ferret, file)) ?? new Set();
  if (known.has(from)) return;
  writes.set(keyOf(ferret, file), known.add(from));
  for (const listener of [...listeners]) listener();
}

/** The newest noted write of `file` that began no later than `at`. */
export const lastWriteBefore = (ferret: string, file: string, at: number): number | undefined =>
  [...(writes.get(keyOf(ferret, file)) ?? [])].filter(from => from <= at).sort((a, b) => b - a)[0];

export const subscribeToWrites = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
