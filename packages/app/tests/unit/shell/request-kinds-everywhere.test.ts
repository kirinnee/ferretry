/**
 * THE PROOF BY ANOTHER PAIR OF EYES (the one request card): over EVERY plugin that gives the Requests host a kind of card, a card that says
 * it may be drawn whole outside the window (`anywhere: true`: a chat, an item, a list) shows no field to type in, no password and no code.
 * A kind that does not say so is drawn there as "Open the request" alone (the host's own rule, `request-card.test.tsx`), so it needs no look here.
 *
 * The kinds are FOUND, not listed: every source file that builds `RequestCard`s with a `render`. A kind somebody adds later is read by this row
 * with no line added, and one that says `anywhere: true` while its drawing (the file and every file it imports from its own package) holds an
 * input is red. A scan that finds fewer kinds than there are today is red too: nothing is "proved" over an empty list.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** What a drawing outside the window may never hold: something to type in, a password, a code field. */
const TYPING = [
  /<input\b/iu,
  /<textarea\b/iu,
  /<select\b/iu,
  /contentEditable/u,
  /type=["']password["']/u,
  /<(?:Input|Textarea|TextArea|TextField|SecretField|SecretInput|PasswordField|PasswordInput|CodeField|CodeInput|OtpInput|PinInput)\b/u,
  /\binputMode=/u,
  /\bautoComplete=/u,
] as const;

const ROOT = resolve(import.meta.dir, '../../../../..');

/** What a kind's drawing is, as the scan reads it: its own text, and the text of everything it imports from its own package. */
export interface KindSource {
  readonly file: string;
  readonly says: boolean;
  /** The files of its drawing by path, with their text. */
  readonly drawing: ReadonlyMap<string, string>;
}

/** The faults of one kind: the files of its drawing that hold something to type in while the kind says it may stand anywhere. */
export function faultsOf(kind: KindSource): readonly string[] {
  if (!kind.says) return [];
  const faults: string[] = [];
  for (const [file, text] of kind.drawing)
    for (const pattern of TYPING)
      if (pattern.test(text)) faults.push(`${file} holds ${String(pattern)} but ${kind.file} says anywhere: true`);
  return faults;
}

const IMPORT = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu;

function resolveImport(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  for (const candidate of [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.js`,
    join(base, 'index.tsx'),
    join(base, 'index.ts'),
  ])
    if (/\.(?:tsx?|js)$/u.test(candidate) && existsSync(candidate)) return candidate;
  return undefined;
}

/** The file and every file it imports by a relative path, whole. (Other packages are other kinds' own business; a shared part holds no field.) */
function drawingOf(file: string): ReadonlyMap<string, string> {
  const seen = new Map<string, string>();
  const todo = [file];
  while (todo.length > 0) {
    const next = todo.pop() as string;
    if (seen.has(next)) continue;
    const text = readFileSync(next, 'utf8');
    seen.set(relative(ROOT, next), text);
    for (const match of text.matchAll(IMPORT)) {
      const found = resolveImport(next, match[1] as string);
      if (found !== undefined && !seen.has(relative(ROOT, found)) && !found.includes('/tests/')) todo.push(found);
    }
  }
  return seen;
}

/** A source file that gives the Requests host cards that draw themselves. */
const isKindFile = (text: string): boolean =>
  /\bRequestCard\b/u.test(text) && /\brender:\s*(?:\([^)]*\)|\w+)\s*=>/u.test(text);

async function discover(): Promise<readonly KindSource[]> {
  const found: KindSource[] = [];
  const glob = new Bun.Glob('packages/**/*.{ts,tsx}');
  for await (const path of glob.scan({ cwd: ROOT, onlyFiles: true })) {
    if (/(?:^|\/)(?:node_modules|tests|testing|dist)\//u.test(path) || path.endsWith('.d.ts')) continue;
    // The host draws the cards; it is not a kind.
    if (path === 'packages/app/src/shell/request-card.tsx' || path === 'packages/app/src/shell/request-kinds.ts')
      continue;
    const full = join(ROOT, path);
    const text = readFileSync(full, 'utf8');
    if (!isKindFile(text)) continue;
    found.push({ file: path, says: /\banywhere:\s*true\b/u.test(text), drawing: drawingOf(full) });
  }
  return found;
}

describe('every kind of request card: what may stand outside the window', () => {
  it('finds the kinds by what they are, and in the number there are today at least', async () => {
    const kinds = await discover();
    // Ten at the time of writing (accounts: sign-in grant, stop, ssh grant, password change, the sign-in kind, one without the agenda; vault; kernel: held change, held set; agenda).
    expect(kinds.length, kinds.map(kind => kind.file).join('\n')).toBeGreaterThanOrEqual(10);
    expect(
      kinds.some(kind => kind.says),
      'at least one kind may be drawn whole outside the window',
    ).toBe(true);
  });

  it('no kind that may be drawn whole anywhere shows something to type in, a password or a code', async () => {
    const faults = (await discover()).flatMap(faultsOf);
    expect(faults).toEqual([]);
  });

  it('is red for a kind that breaks it (a kind that says anywhere: true and draws an input), and quiet for the same drawing without the word', () => {
    const drawing = new Map([
      ['packages/zz/app/bad-kind.tsx', '<label>Code <input type="text" inputMode="numeric" /></label>'],
    ]);
    expect(faultsOf({ file: 'packages/zz/app/bad-kind.tsx', says: true, drawing }).length).toBeGreaterThanOrEqual(2);
    expect(faultsOf({ file: 'packages/zz/app/bad-kind.tsx', says: false, drawing })).toEqual([]);
    const field = new Map([['packages/zz/app/part.tsx', '<SecretField name="token" />']]);
    expect(faultsOf({ file: 'packages/zz/app/bad-kind.tsx', says: true, drawing: field })).toHaveLength(1);
  });

  it("follows the imports of a kind: an input in a file the kind draws with is the kind's own fault", async () => {
    const kinds = await discover();
    const right = kinds.find(kind => kind.file.endsWith('right-question-kind.tsx'));
    expect(right?.says).toBe(true);
    expect((right?.drawing.size ?? 0) > 1, 'the scan read the files the card imports').toBe(true);
  });
});
