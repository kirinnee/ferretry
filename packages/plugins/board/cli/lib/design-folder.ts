/**
 * A DESIGN'S FOLDER, READ (pure): the pages (`<id>.md`), what they are called, their order and groups (`pages.yaml`, which may be left out), and
 * the pictures they show. Every fault is named with its file and line, all of them in one answer: a ferret mends the folder once, not ten times.
 */
import { oldDrawingsLine } from '@ferretry/std/drawn-parts';
import { readConfigText } from '@ferretry/std/yaml';
import { z } from 'zod';
import {
  DESIGN_LIMITS,
  DesignPageIdSchema,
  type DesignPicture,
  DesignPicturePathSchema,
  PICTURE_ALONE,
  picturesOfPage,
} from '../../contract/index.ts';

/** The list of the pages, in the order they are read. */
export const PAGES_FILE = 'pages.yaml';
/** Above this a page is hard to read and slow to draw on a phone. */
const LONG_PAGE_BYTES = 50 * 1024;

/** A file of the folder as the disk has it; a picture's bytes are read only when a page shows it. */
export interface FolderFile {
  /** From the folder on, with `/`. */
  readonly path: string;
  readonly bytes: number;
}

interface FolderPage {
  readonly id: string;
  readonly file: string;
  readonly title: string;
  readonly group?: string;
  readonly text: string;
}

export interface DesignFolderReading {
  readonly pages: readonly FolderPage[];
  /** The pictures its pages show, each once. */
  readonly pictures: readonly string[];
  /** What has to be mended first. */
  readonly faults: readonly string[];
  /** What a person should know; the folder is good all the same. */
  readonly warnings: readonly string[];
}

const PagesFileSchema = z.strictObject({
  pages: z
    .array(
      z.union([
        z.string(),
        z.strictObject({ group: z.string().trim().min(1).max(60), pages: z.array(z.string()).min(1) }),
      ]),
    )
    .min(1),
});

interface Listed {
  readonly id: string;
  readonly group?: string;
}

/** `rain.md` and `rain.dh.md` are both the page `rain`. */
const pageOf = (path: string): string | undefined => /^([^/]+?)(?:\.dh)?\.md$/u.exec(path)?.[1];

interface Line {
  readonly number: number;
  readonly text: string;
}

/** What the ending of a picture says it is; the daemon looks at its bytes. */
export const pictureType = (path: string): DesignPicture['type'] | undefined => {
  const ending = /\.([a-z]+)$/iu.exec(path)?.[1]?.toLowerCase();
  if (ending === 'jpg') return 'jpeg';
  return ending === 'png' || ending === 'jpeg' || ending === 'webp' || ending === 'gif' || ending === 'svg'
    ? ending
    : undefined;
};

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
/** The lines a reader sees as words: nothing inside a code block, and no code inside a line. */
const wordLines = (text: string): readonly Line[] => {
  const lines: Line[] = [];
  let fence: string | undefined;
  for (const [at, line] of text.split(/\r\n|\r|\n/u).entries()) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (
        mark !== undefined &&
        mark[0] === fence[0] &&
        mark.length >= fence.length &&
        FENCE.exec(line)?.[2]?.trim() === ''
      )
        fence = undefined;
      continue;
    }
    if (mark !== undefined) {
      fence = mark;
      continue;
    }
    lines.push({ number: at + 1, text: line.replace(/(`+)(?!`).*?[^`]\1(?!`)/gu, '') });
  }
  return lines;
};

const titleOf = (lines: readonly Line[]): string | undefined => {
  const heading = lines.find(line => /^#\s+\S/u.test(line.text));
  return heading?.text
    .replace(/^#\s+/u, '')
    .replace(/\s+#+\s*$/u, '')
    .trim();
};

const LINK = /(!?)\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+["'(][^)]*)?\s*\)/gu;
const IMAGE_TAG = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/giu;
const decoded = (target: string): string => {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
};

interface Target {
  readonly line: number;
  readonly picture: boolean;
  readonly to: string;
}
const targetsOf = (lines: readonly Line[]): readonly Target[] =>
  lines.flatMap(({ number, text }) => [
    ...[...text.matchAll(LINK)].map(found => ({ line: number, picture: found[1] === '!', to: found[2] ?? '' })),
    ...[...text.matchAll(IMAGE_TAG)].map(found => ({ line: number, picture: true, to: found[1] ?? '' })),
  ]);

/** The order the folder's own list gives, or by file name when it has none. */
const listedPages = (
  yaml: string | undefined,
  ids: readonly string[],
): { listed: readonly Listed[]; faults: string[] } => {
  if (yaml === undefined) return { listed: ids.toSorted().map(id => ({ id })), faults: [] };
  const text = readConfigText(yaml);
  if (!text.ok) {
    const [fault] = text.errors;
    const at = fault?.position === undefined ? '' : `:${String(fault.position.line)}`;
    return { listed: [], faults: [`${PAGES_FILE}${at}: ${fault?.message ?? 'this is no YAML'}`] };
  }
  const read = PagesFileSchema.safeParse(text.read.value);
  if (!read.success)
    return {
      listed: [],
      faults: [
        `${PAGES_FILE}: write "pages:" and under it the names of the pages in order; a group is "- group: Water" with its own "pages: [rain, tank]"`,
      ],
    };
  const listed = read.data.pages.flatMap((each): readonly Listed[] =>
    typeof each === 'string' ? [{ id: each }] : each.pages.map(id => ({ id, group: each.group })),
  );
  const faults: string[] = [];
  const seen = new Set<string>();
  for (const { id } of listed) {
    if (seen.has(id)) faults.push(`${PAGES_FILE}: ${id} is named twice`);
    else if (!ids.includes(id)) faults.push(`${PAGES_FILE}: there is no page ${id}.md`);
    seen.add(id);
  }
  const groups = listed.map(each => each.group);
  for (const group of new Set(groups))
    if (groups.lastIndexOf(group) - groups.indexOf(group) + 1 !== groups.filter(each => each === group).length)
      faults.push(
        group === undefined
          ? `${PAGES_FILE}: the pages without a group stand together, at the start or at the end`
          : `${PAGES_FILE}: the group ${group} is named twice`,
      );
  for (const id of ids) if (!seen.has(id)) faults.push(`${PAGES_FILE}: the page ${id} is not in the list`);
  return { listed, faults };
};

export const readDesignFolder = (
  files: readonly FolderFile[],
  texts: ReadonlyMap<string, string>,
  task?: string,
): DesignFolderReading => {
  const faults: string[] = [];
  const warnings: string[] = [];
  const found = new Map<string, { file: string; lines: readonly Line[]; text: string }>();
  for (const { path, bytes } of files) {
    const id = pageOf(path);
    if (id === undefined) continue;
    const named = DesignPageIdSchema.safeParse(id);
    if (!named.success) faults.push(`${path}: ${named.error.issues[0]?.message ?? 'this is no name for a page'}`);
    else if (found.has(id)) faults.push(`${path}: there are two files for the page ${id}`);
    else if (bytes > DESIGN_LIMITS.pageBytes)
      faults.push(
        `${path}: ${String(Math.ceil(bytes / 1024))} KB, and a page is at most ${String(DESIGN_LIMITS.pageBytes / 1024)} KB: split it`,
      );
    else {
      const text = texts.get(path) ?? '';
      if (text.trim() === '') faults.push(`${path}: the page is empty`);
      if (bytes > LONG_PAGE_BYTES)
        warnings.push(`${path}: ${String(Math.ceil(bytes / 1024))} KB is long for one page: two are easier to read`);
      const old = oldDrawingsLine([text]);
      if (old !== undefined) warnings.push(`${path}: ${old}`);
      found.set(id, { file: path, lines: wordLines(text), text });
    }
  }
  if (found.size === 0 && faults.length === 0) faults.push('there is no page here: a page is a file like overview.md');
  if (found.size > DESIGN_LIMITS.pages)
    faults.push(`${String(found.size)} pages, and a design has at most ${String(DESIGN_LIMITS.pages)}`);

  const there = new Map(files.map(file => [file.path, file]));
  const pictures = new Set<string>();
  for (const [id, page] of found) {
    if (titleOf(page.lines) === undefined && page.text.trim() !== '')
      faults.push(`${page.file}: start the page with its title, a line like "# ${id}"`);
    // Lines whose picture has a fault of its own: that is said, not where it stands too.
    const said = new Set<number>();
    const wrong = (line: number, words: string): void => {
      said.add(line);
      faults.push(`${page.file}:${String(line)}: ${words}`);
    };
    for (const { line, picture, to } of targetsOf(page.lines)) {
      const at = `${page.file}:${String(line)}`;
      const target = decoded(to.split(/[?#]/u)[0] ?? '').replace(/^\.\//u, '');
      if (/^(?:mailto:|tel:)/iu.test(to) || (!picture && (/^https?:/iu.test(to) || target === ''))) continue;
      if (picture) {
        if (/^[a-z][a-z0-9+.-]*:/iu.test(to) || to.startsWith('//'))
          wrong(line, `the picture ${to} is not in this folder: put the file into pictures/`);
        else if (!DesignPicturePathSchema.safeParse(target).success)
          wrong(line, `the picture ${to} is outside of this folder, or has a name that cannot be used`);
        else if (!there.has(target)) wrong(line, `there is no picture ${target}`);
      } else {
        const name = target.replace(/(?:\.dh)?\.md$/u, '');
        if (!found.has(name)) faults.push(`${at}: the link goes to ${to}, and there is no such page`);
      }
    }
    // What the page draws, and nothing else, goes along.
    const { drawn, unseen } = picturesOfPage(page.text, files);
    for (const path of drawn) pictures.add(path);
    for (const line of unseen) if (!said.has(line)) faults.push(`${page.file}:${String(line)}: ${PICTURE_ALONE}`);
    if (task === undefined) continue;
    for (const line of page.lines)
      for (const reference of line.text.matchAll(/&([A-Z]+[1-9][0-9]*)\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/gu))
        if (reference[1] === task && reference[2] !== 'spec' && !found.has(reference[2] ?? ''))
          faults.push(`${page.file}:${String(line.number)}: ${reference[0]} is no page of this design`);
  }

  const { listed, faults: order } = listedPages(texts.get(PAGES_FILE), [...found.keys()]);
  faults.push(...order);
  if (pictures.size > DESIGN_LIMITS.pictures)
    faults.push(`${String(pictures.size)} pictures, and a design has at most ${String(DESIGN_LIMITS.pictures)}`);
  let total = [...found.values()].reduce((sum, page) => sum + (there.get(page.file)?.bytes ?? 0), 0);
  for (const path of pictures) {
    const bytes = there.get(path)?.bytes ?? 0;
    total += bytes;
    if (bytes > DESIGN_LIMITS.pictureBytes)
      faults.push(`${path}: ${megabytes(bytes)}, and a picture is at most ${megabytes(DESIGN_LIMITS.pictureBytes)}`);
  }
  if (total > DESIGN_LIMITS.versionBytes)
    faults.push(`${megabytes(total)} in all, and a design is at most ${megabytes(DESIGN_LIMITS.versionBytes)}`);
  const unused = files
    .map(file => file.path)
    .filter(path => pageOf(path) === undefined && path !== PAGES_FILE && !pictures.has(path));
  // A picture nobody would see is a page that forgot it; anything else in the folder is the ferret's own.
  for (const path of unused.filter(each => pictureType(each) !== undefined))
    faults.push(`${path}: no page shows this picture: show it on a page, or take the file away`);
  const others = unused.filter(path => pictureType(path) === undefined);
  if (others.length > 0)
    warnings.push(
      `no page shows ${others.slice(0, 5).join(', ')}${others.length > 5 ? ` and ${String(others.length - 5)} more` : ''}: not handed over`,
    );

  return {
    pages: listed.flatMap(({ id, group }): readonly FolderPage[] => {
      const page = found.get(id);
      return page === undefined
        ? []
        : [
            {
              id,
              file: page.file,
              title: (titleOf(page.lines) ?? id).slice(0, 120),
              text: page.text,
              ...(group === undefined ? {} : { group: group.trim() }),
            },
          ];
    }),
    pictures: [...pictures],
    faults,
    warnings,
  };
};

const megabytes = (bytes: number): string => `${String(Math.ceil((bytes / 1024 / 1024) * 10) / 10)} MB`;

/** `pages.yaml` for the pages of a version, in their order and groups. Names are quoted, so no title is read as YAML. */
export const pagesYaml = (pages: readonly { readonly id: string; readonly group?: string | undefined }[]): string => {
  const lines = ['pages:'];
  let group: string | undefined;
  for (const page of pages) {
    if (page.group === undefined) lines.push(`  - ${JSON.stringify(page.id)}`);
    else {
      if (page.group !== group) lines.push(`  - group: ${JSON.stringify(page.group)}`, '    pages:');
      lines.push(`      - ${JSON.stringify(page.id)}`);
    }
    group = page.group;
  }
  return `${lines.join('\n')}\n`;
};
