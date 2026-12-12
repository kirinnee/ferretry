/**
 * THE APP'S HALF OF A PROJECT'S SETTINGS FILE (`config/projects/<project-id>.yaml`, B5-19 S5).
 *
 * The file is the kernel's to read and write (`GET|PUT /v1/config/file`): the daemon checks every write against
 * `ProjectSettingsSchema`, so a document this app wrote wrongly is refused there, never half kept. The file is two small
 * sections of plain values, so it is read and written here as exactly that and no more: a file the reader below does not
 * understand (a flow-style mapping, an anchor, a list) is NEVER rewritten, because rewriting it would lose what the
 * person put there. Comment lines at the top are kept.
 */
import { z } from 'zod';
import { type ProjectSettings, ProjectSettingsSchema, projectSettingsPath } from '../../contract/index.ts';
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
export function parseSettingsText(text: string): { settings: ProjectSettings; header: readonly string[] } {
  const header: string[] = [];
  const sections: Record<string, Record<string, string | undefined>> = {};
  let current: Record<string, string | undefined> | undefined;
  let started = false;
  try {
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      if (line.trim().startsWith('#')) {
        if (!started) header.push(line.trim());
        continue;
      }
      if (line.trim() === '{}') continue;
      const top = TOP.exec(line);
      if (top?.[1] !== undefined) {
        started = true;
        if ((top[2] ?? '').trim() !== '' && !(top[2] ?? '').trim().startsWith('#')) throw new Error('inline');
        current = {};
        sections[top[1]] = current;
        continue;
      }
      const nested = NESTED.exec(line);
      if (nested?.[2] === undefined || current === undefined) throw new Error('shape');
      current[nested[2]] = scalar(nested[3] ?? '');
    }
    const clean = Object.fromEntries(
      Object.entries(sections).map(([name, values]) => [
        name,
        Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)),
      ]),
    );
    const parsed = ProjectSettingsSchema.safeParse(clean);
    if (!parsed.success) throw new Error('schema');
    return { settings: parsed.data, header };
  } catch {
    throw new Error(SETTINGS_FILE_NOT_UNDERSTOOD);
  }
}

/** The file's text for these settings: header comments kept, only the keys that hold a value, strings double-quoted. */
export function renderSettingsText(settings: ProjectSettings, header: readonly string[] = []): string {
  const lines = [...header];
  const section = (name: string, pairs: readonly (readonly [string, string | undefined])[]) => {
    const present = pairs.filter((pair): pair is readonly [string, string] => pair[1] !== undefined);
    if (present.length === 0) return;
    lines.push(`${name}:`, ...present.map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`));
  };
  section('defaults', [['runtime', settings.defaults?.runtime]]);
  section('setup', [['completedAt', settings.setup?.completedAt]]);
  return lines.length === header.length ? `${[...header, '{}'].join('\n')}\n` : `${lines.join('\n')}\n`;
}

/** A project's settings as they are on disk now, and the etag to write against. A project with no file has none: `{}`. */
export interface ProjectSettingsView {
  readonly settings: ProjectSettings;
  readonly etag: string;
  readonly header: readonly string[];
}

export const readProjectSettings = async (client: ProjectsClient, projectId: string): Promise<ProjectSettingsView> => {
  const view = FileViewSchema.parse(await client.call(READ, { query: { path: projectSettingsPath(projectId) } }));
  const { settings, header } = view.exists ? parseSettingsText(view.text) : { settings: {}, header: [] };
  return { settings, etag: view.etag, header };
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
      body: { path: projectSettingsPath(projectId), text: renderSettingsText(next, before.header), etag: before.etag },
    }),
  );
  return result.outcome === 'pending' ? 'held' : 'applied';
};
