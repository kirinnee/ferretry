/**
 * WHICH DECLARED SETTINGS THE LAST CHANGE OF A FILE MOVED, for the box in the chat. Of the version before, a reader is told the
 * declared settings that differ and nothing else, and those only as the read mask shows them: a value the mask cuts is left out,
 * and a text it withholds says nothing at all.
 */
import { instantFromEpochMs } from '@ferretry/std';
import { HIDDEN_VALUE_TEXT } from '@ferretry/std/secret-reference';
import { readConfigText } from '@ferretry/std/yaml';
import type { ConfigBefore } from '../../contract/ports.ts';
import type { SettableDecl } from '../../manifest/settables.ts';
import { settingInFile } from '../../manifest/setting-file.ts';
import type { ShownConfigText } from './shown-text.ts';

/** `changed` in the answer of `GET /v1/config/file`. */
export interface ChangedSettings {
  /** When, as an ISO instant. */
  readonly at: string;
  /** The ferret that wrote it with its own config door. */
  readonly ferret?: string;
  /** It was found in the file: an editor's save, by nobody the daemon can name. */
  readonly found?: true;
  /** `before`: the old value as a word of the setting, `null` when the key was not there; absent when it can not be said. */
  readonly settings: readonly { readonly name: string; readonly before?: string | null }[];
}

const rootOf = (text: string): unknown => {
  const read = readConfigText(text);
  return read.ok ? read.read.value : undefined;
};

export function changedSettings(
  settables: readonly SettableDecl[],
  path: string,
  before: ConfigBefore,
  /** The mask of `./shown-text.ts` for this file. */
  shown: (text: string) => ShownConfigText,
  /** The file as the reader is shown it. */
  now: string | undefined,
): ChangedSettings | undefined {
  const old = before.text === null ? undefined : shown(before.text);
  if (old?.kind === 'withheld') return undefined;
  const [was, is] = [old === undefined ? undefined : rootOf(old.text), now === undefined ? undefined : rootOf(now)];
  const settings = settables.flatMap(decl => {
    if (decl.stored?.file !== path) return [];
    const [first, second] = [settingInFile(decl, was), settingInFile(decl, is)];
    if (first.absent === second.absent && first.value === second.value) return [];
    const word = first.absent ? null : first.value;
    const said = word === null || (word !== undefined && !word.includes(HIDDEN_VALUE_TEXT));
    return [{ name: decl.name, ...(said ? { before: word } : {}) }];
  });
  if (settings.length === 0) return undefined;
  const { at, ferret, found } = before;
  return {
    at: instantFromEpochMs(at),
    ...(ferret === undefined ? {} : { ferret }),
    ...(found === undefined ? {} : { found }),
    settings,
  };
}
