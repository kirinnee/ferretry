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
  // A box to tick or a radio is not something to type in; any other <input> is. (Case matters: `z.ZodType<Input>` is a type, not a tag.)
  /<input\b(?![^>]*\btype=["'](?:checkbox|radio)["'])/u,
  /<textarea\b/iu,
  /<select\b/iu,
  /contentEditable/u,
  /type=["']password["']/u,
  // A tag is a `<` with no letter, digit or dot right before it (`z.ZodType<Input>` and `Array<Input>` are types), closed by a blank, a slash or `>`.
  /(?<![\w$.])<(?:Input|Textarea|TextArea|TextField|SecretField|SecretInput|PasswordField|PasswordInput|CodeField|CodeInput|OtpInput|PinInput|SelectBox|PickerCombobox|FormField)(?=[\s/>])/u,
  /\binputMode=/u,
  /\bautoComplete=/u,
] as const;

/**
 * Whether a kind's own text says it may be drawn anywhere: `anywhere: true`, `anywhere: <anything but false>` (a rule, a call) and the shorthand
 * `anywhere,` or `{ anywhere }`. Only the word `false` after the colon means it may not.
 */
export const saysAnywhere = (text: string): boolean =>
  /\banywhere\s*:\s*(?!false\b)\S/u.test(text) ||
  /^\s*anywhere\s*,?\s*$/mu.test(text) ||
  /[{,]\s*anywhere\s*[,}]/u.test(text);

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

/**
 * The kinds, read ONCE for every row. A unit test may start no process (`git` is refused), so the files come from one scan of the `app/` folder of each
 * core piece and plugin ONLY: the pattern fixes the level, so no `node_modules` and no other folder of a package is entered. Each file found is read whole.
 * The host draws the cards and is not a kind.
 */
const HOST = new Set(['packages/app/src/shell/request-card.tsx', 'packages/app/src/shell/request-kinds.ts']);
const listKindFiles = (): readonly string[] =>
  [...new Bun.Glob('packages/{core,plugins}/*/app/**/*.{ts,tsx}').scanSync({ cwd: ROOT, onlyFiles: true })].filter(
    path => !HOST.has(path) && !path.endsWith('.d.ts') && !/(?:^|\/)(?:tests|testing|__tests__)\//u.test(path),
  );

let kinds: readonly KindSource[] | undefined;
const discover = (): readonly KindSource[] => {
  kinds ??= listKindFiles()
    .map(path => ({ path, full: join(ROOT, path) }))
    .filter(({ full }) => isKindFile(readFileSync(full, 'utf8')))
    .map(({ path, full }) => ({
      file: path,
      says: saysAnywhere(readFileSync(full, 'utf8')),
      drawing: drawingOf(full),
    }));
  return kinds;
};

/** Kinds that must be found, by name: one that says anywhere, and one of each place a request card is drawn (accounts, vault, kernel). A kind that goes is named here, never a riddle of a number. */
const NAMED = [
  'packages/plugins/agenda/app/features/requests/right-question-kind.tsx',
  'packages/plugins/accounts/app/features/sign-in-approval/sign-in-grant-kind.tsx',
  'packages/core/vault/app/features/input/request-kind.tsx',
  'packages/core/kernel/app/config-files/held-set-request.tsx',
] as const;

describe('every kind of request card: what may stand outside the window', () => {
  it('finds the kinds by what they are, and in the number there are today at least', () => {
    const found = discover().map(kind => kind.file);
    for (const name of NAMED) expect(found, `${name} is no kind any more, or was renamed`).toContain(name);
    expect(
      discover().some(kind => kind.says),
      'at least one kind may be drawn whole outside the window',
    ).toBe(true);
  });

  it('no kind that may be drawn whole anywhere shows something to type in, a password or a code', () => {
    const faults = discover().flatMap(faultsOf);
    expect(faults, faults.join('\n')).toEqual([]);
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

  it('a tick box or a radio is no field to type in, a type argument is no tag, a text box is a fault', () => {
    const faults = (text: string) =>
      faultsOf({ file: 'packages/zz/app/k.tsx', says: true, drawing: new Map([['packages/zz/app/p.tsx', text]]) });
    expect(
      faults('<input\n  type="checkbox"\n  checked={a}\n  onChange={event => b(event.target.checked)}\n/>'),
    ).toEqual([]);
    expect(faults('<input type="radio" name="a" />')).toEqual([]);
    expect(faults('readonly input?: z.ZodType<Input>;')).toEqual([]);
    expect(faults('<input type="text" />')).toHaveLength(1);
    expect(faults('<input value={v} onChange={e => set(e.target.value)} />')).toHaveLength(1);
    expect(faults('<Input name="a" />')).toHaveLength(1);
    expect(faults('<FormField>')).toHaveLength(1);
    expect(faults('<Input/>')).toHaveLength(1);
    expect(faults('const a: Array<Input> = []; type B = Map<string, Input>;')).toEqual([]);
  });

  it('reads `anywhere` as yes unless it is the word false (a rule, a call, the shorthand)', () => {
    expect(saysAnywhere('anywhere: true,')).toBe(true);
    expect(saysAnywhere('anywhere: card.forms.length === 0,')).toBe(true);
    expect(saysAnywhere('  anywhere,\n')).toBe(true);
    expect(saysAnywhere('const kind = { key, anywhere }')).toBe(true);
    expect(saysAnywhere('anywhere: false,')).toBe(false);
    expect(saysAnywhere('a card that is never drawn elsewhere')).toBe(false);
    const field = new Map([['packages/zz/app/part.tsx', '<SelectBox name="a" /><PickerCombobox /><FormField />']]);
    expect(faultsOf({ file: 'packages/zz/app/bad-kind.tsx', says: true, drawing: field })).toHaveLength(1);
  });

  it("follows the imports of a kind: an input in a file the kind draws with is the kind's own fault", () => {
    const right = discover().find(kind => kind.file.endsWith('right-question-kind.tsx'));
    expect(right?.says).toBe(true);
    expect((right?.drawing.size ?? 0) > 1, 'the scan read the files the card imports').toBe(true);
  });
});
