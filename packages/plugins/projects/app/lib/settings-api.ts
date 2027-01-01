/**
 * THE APP'S HALF OF A PROJECT'S SETTINGS FILE (`config/projects/<project-id>.yaml`, B5-19 S5).
 *
 * The file is the kernel's to read and write (`GET|PUT /v1/config/file`): the daemon checks every write against
 * `ProjectSettingsSchema`, so a document this app wrote wrongly is refused there, never half kept. The file is two small
 * sections of plain values, so it is read and written here as exactly that and no more: a file the reader below does not
 * understand (a flow-style mapping, an anchor, a list) is NEVER rewritten, because rewriting it would lose what the
 * person put there. A save edits the text line by line, so every comment and the order of the lines stay; only the
 * values that changed are touched.
 */
import { z } from 'zod';
import {
  type MergeConsentSetting,
  type ProjectSettings,
  ProjectSettingsSchema,
  projectSettingsPath,
} from '../../contract/index.ts';
import type { ProjectsClient } from './client.ts';

const READ = 'GET /v1/config/file' as const;
const WRITE = 'PUT /v1/config/file' as const;

const FileViewSchema = z.looseObject({ exists: z.boolean(), text: z.string(), etag: z.string().min(1) });
const PutResultSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

/** Said when the file holds something this screen cannot rewrite without losing it. */
export const SETTINGS_FILE_NOT_UNDERSTOOD =
  'This project’s settings file was edited by hand in a way this screen cannot change. Edit it under Settings › Config files.';

/** A section's `key: value` lines, two spaces in. Anything else under a section is not understood. */
const NESTED = /^( {2,}|\t)([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u;
const TOP = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u;
/** One item of a list under a key (`    - owner/name`); only the repository order has one. */
const LIST_ITEM = /^( {2,}|\t)-[ \t]+(.*)$/u;

/** The text of one scalar: a double-quoted JSON-style string, a single-quoted one, or a bare word. `undefined` for none. */
const scalar = (raw: string): string | undefined => {
  const text = raw.trim();
  if (text === '' || text === 'null' || text === '~') return undefined;
  if (text.startsWith('"')) {
    const end = text.lastIndexOf('"');
    const rest = text.slice(end + 1).trim();
    if (end === 0 || (rest !== '' && !rest.startsWith('#'))) throw new Error('unquoted');
    return JSON.parse(text.slice(0, end + 1)) as string;
  }
  if (text.startsWith("'")) {
    const end = text.lastIndexOf("'");
    if (end === 0) throw new Error('unquoted');
    return text.slice(1, end).replaceAll("''", "'");
  }
  if (/^[[{&*!|>%@`]/u.test(text)) throw new Error('not a plain scalar');
  return text.replace(/\s+#.*$/u, '');
};

/**
 * Reads the file's text into settings. Every top-level key must be a section of plain `key: value` lines; `{}` and an
 * empty file are the empty settings. Throws {@link SETTINGS_FILE_NOT_UNDERSTOOD} for anything else (and for text the
 * schema refuses), so the caller never rewrites a file it could not read whole.
 */
export function parseSettingsText(text: string): { settings: ProjectSettings } {
  const sections: Record<string, Record<string, string | string[] | undefined>> = {};
  let current: Record<string, string | string[] | undefined> | undefined;
  let lastKey: string | undefined;
  try {
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      if (line.trim().startsWith('#')) continue;
      if (line.trim() === '{}') continue;
      const top = TOP.exec(line);
      if (top?.[1] !== undefined) {
        if ((top[2] ?? '').trim() !== '' && !(top[2] ?? '').trim().startsWith('#')) throw new Error('inline');
        current = {};
        lastKey = undefined;
        sections[top[1]] = current;
        continue;
      }
      const item = LIST_ITEM.exec(line);
      if (item?.[2] !== undefined) {
        const held = lastKey === undefined ? undefined : current?.[lastKey];
        const value = scalar(item[2]);
        if (current === undefined || lastKey === undefined || value === undefined || typeof held === 'string')
          throw new Error('shape');
        current[lastKey] = [...(held ?? []), value];
        continue;
      }
      const nested = NESTED.exec(line);
      if (nested?.[2] === undefined || current === undefined) throw new Error('shape');
      current[nested[2]] = scalar(nested[3] ?? '');
      lastKey = nested[2];
    }
    const clean = Object.fromEntries(
      Object.entries(sections).map(([name, values]) => [
        name,
        Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)),
      ]),
    );
    const parsed = ProjectSettingsSchema.safeParse(clean);
    if (!parsed.success) throw new Error('schema');
    return { settings: parsed.data };
  } catch {
    throw new Error(SETTINGS_FILE_NOT_UNDERSTOOD);
  }
}

/** The value of one key as written: a double-quoted string. */
const quoted = (value: string): string => JSON.stringify(value);

/** The keys this screen writes: each section, then its key, and the value the settings hold for it. */
const wanted = (settings: ProjectSettings): readonly { section: string; key: string; value: string | undefined }[] => [
  { section: 'defaults', key: 'runtime', value: settings.defaults?.runtime },
  { section: 'setup', key: 'completedAt', value: settings.setup?.completedAt },
  { section: 'consent', key: 'merge', value: settings.consent?.merge },
  { section: 'browser', key: 'homeProfile', value: settings.browser?.homeProfile },
];

/** Where a line's value ends and its trailing `# …` comment begins (the whole text when there is none). */
const commentStart = (rest: string): number => {
  let inDouble = false;
  let inSingle = false;
  for (let index = 0; index < rest.length; index++) {
    const char = rest[index];
    if (inDouble) {
      if (char === '\\') index++;
      else if (char === '"') inDouble = false;
    } else if (inSingle) {
      if (char === "'") inSingle = false;
    } else if (char === '"') inDouble = true;
    else if (char === "'") inSingle = true;
    else if (char === '#' && (index === 0 || /\s/u.test(rest[index - 1] ?? ''))) return index;
  }
  return rest.length;
};

/**
 * The file's text with these settings, edited line by line: every line the person wrote stays where it is, comments
 * included. Only a key whose value changed has its value part replaced (a trailing `# …` stays); a missing key is added
 * at the end of its section (or the section at the end of the file); a key that holds no value any more is dropped.
 * `text` must be a file {@link parseSettingsText} understood.
 */
export function renderSettingsText(settings: ProjectSettings, text = ''): string {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  // `{}` stands for "nothing here"; it goes as soon as a section is written.
  const empty = lines.findIndex(line => line.trim() === '{}');
  const sections = new Map<string, { start: number; keys: Map<string, number> }>();
  let current: { start: number; keys: Map<string, number> } | undefined;
  lines.forEach((line, index) => {
    if (line.trim() === '' || line.trim().startsWith('#') || line.trim() === '{}') return;
    const top = TOP.exec(line);
    if (top?.[1] !== undefined) {
      current = { start: index, keys: new Map() };
      sections.set(top[1], current);
      return;
    }
    const nested = NESTED.exec(line);
    if (nested?.[2] !== undefined && current !== undefined) current.keys.set(nested[2], index);
  });

  const drop = new Set<number>();
  const replace = new Map<number, string>();
  const insert = new Map<number, string[]>();
  const append: string[] = [];
  for (const { section, key, value } of wanted(settings)) {
    const found = sections.get(section);
    const at = found?.keys.get(key);
    if (at !== undefined) {
      if (value === undefined) {
        drop.add(at);
        continue;
      }
      const line = lines[at] ?? '';
      const nested = NESTED.exec(line);
      const rest = nested?.[3] ?? '';
      const head = line.slice(0, line.length - rest.length);
      const before = /[ \t]$/u.test(head) ? head : `${head} `;
      const comment = rest.slice(commentStart(rest));
      const existing = scalar(rest);
      if (existing === value) continue;
      const gap = comment === '' ? '' : ` ${comment}`;
      replace.set(at, `${before}${quoted(value)}${gap}`);
    } else if (value !== undefined && found !== undefined) {
      const last = Math.max(found.start, ...found.keys.values());
      insert.set(last, [...(insert.get(last) ?? []), `  ${key}: ${quoted(value)}`]);
    } else if (value !== undefined) {
      append.push(`${section}:`, `  ${key}: ${quoted(value)}`);
    }
  }
  // A section whose every key was dropped goes too, with no empty `defaults:` left behind.
  for (const [, found] of sections) {
    const all = [...found.keys.values()];
    if (all.length > 0 && all.every(index => drop.has(index))) drop.add(found.start);
  }

  const out: string[] = [];
  lines.forEach((line, index) => {
    if (index === empty && (append.length > 0 || insert.size > 0)) return;
    if (!drop.has(index)) out.push(replace.get(index) ?? line);
    out.push(...(insert.get(index) ?? []));
  });
  out.push(...append);
  if (!out.some(line => line.trim() !== '' && !line.trim().startsWith('#') && line.trim() !== '{}')) {
    return `${[...out.filter(line => line.trim() !== '{}'), '{}'].join('\n')}\n`;
  }
  return `${out.join('\n')}\n`;
}

/** A project's settings as they are on disk now, and the etag to write against. A project with no file has none: `{}`. */
export interface ProjectSettingsView {
  readonly settings: ProjectSettings;
  readonly etag: string;
  /** The file as it is now: a save edits this text and never rebuilds it. */
  readonly text: string;
}

export const readProjectSettings = async (client: ProjectsClient, projectId: string): Promise<ProjectSettingsView> => {
  const view = FileViewSchema.parse(await client.call(READ, { query: { path: projectSettingsPath(projectId) } }));
  const text = view.exists ? view.text : '';
  return { settings: view.exists ? parseSettingsText(text).settings : {}, etag: view.etag, text };
};

/** `applied`, or `held` (written, waiting for the owner: never the case for these settings, but a daemon may say so). */
export type SettingsWrite = 'applied' | 'held';

/**
 * Changes a project's settings: reads the file, hands the settings to `change`, and writes the answer against the etag it
 * read, so a file that moved meanwhile is refused (a conflict the caller shows) and never overwritten. The schema
 * check is the contract's, here as on the daemon. One write, whatever changed.
 */
export const saveProjectSettings = async (
  client: ProjectsClient,
  projectId: string,
  change: (settings: ProjectSettings) => ProjectSettings,
): Promise<SettingsWrite> => {
  const before = await readProjectSettings(client, projectId);
  const next = ProjectSettingsSchema.parse(change(before.settings));
  const result = PutResultSchema.parse(
    await client.call(WRITE, {
      body: { path: projectSettingsPath(projectId), text: renderSettingsText(next, before.text), etag: before.etag },
    }),
  );
  return result.outcome === 'pending' ? 'held' : 'applied';
};

/**
 * Names the runtime a ferret started from this project begins with, or (`''`) takes the name away so the machine's default
 * applies. One write. The wizard's Defaults step and the Settings screen both save through this.
 */
export const saveDefaultRuntime = async (
  client: ProjectsClient,
  projectId: string,
  runtime: string,
): Promise<SettingsWrite> =>
  await saveProjectSettings(client, projectId, ({ defaults, ...rest }) =>
    runtime === '' ? rest : { ...rest, defaults: { ...defaults, runtime } },
  );

/**
 * Says what a project says about a ferret merging (owner, Q4). `ask` and `never` take effect at once; `always` is standing
 * consent (the suggested default when a lead is granted, never an allow by itself), still held for the owner's confirm: `held`.
 */
export const saveMergeSetting = async (
  client: ProjectsClient,
  projectId: string,
  merge: MergeConsentSetting,
): Promise<SettingsWrite> =>
  await saveProjectSettings(client, projectId, settings => ({ ...settings, consent: { ...settings.consent, merge } }));

/**
 * Names the browser profile a ferret started from this project signs in from, or (`''`) takes the name away so the machine's
 * default profile applies. One write. It names a profile that already exists and grants nothing, so it is never held.
 */
export const saveHomeProfile = async (
  client: ProjectsClient,
  projectId: string,
  profile: string,
): Promise<SettingsWrite> =>
  await saveProjectSettings(client, projectId, ({ browser, ...rest }) => {
    const name = profile.trim();
    const kept = { ...browser };
    delete kept.homeProfile;
    const next = name === '' ? kept : { ...kept, homeProfile: name };
    return Object.keys(next).length === 0 ? rest : { ...rest, browser: next };
  });

/** The merge choice the settings file states and whether the file WAITS for the owner's confirm (`state: pending`). One read. */
export const readMergeFile = async (
  client: ProjectsClient,
  projectId: string,
): Promise<{ readonly merge: MergeConsentSetting; readonly pending: boolean }> => {
  const view = FileViewSchema.extend({ state: z.string().optional() }).parse(
    await client.call(READ, { query: { path: projectSettingsPath(projectId) } }),
  );
  const settings = view.exists ? parseSettingsText(view.text).settings : {};
  return { merge: settings.consent?.merge ?? 'always', pending: view.state === 'pending' };
};
