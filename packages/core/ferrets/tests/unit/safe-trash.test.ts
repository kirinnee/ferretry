import { expect, test } from 'bun:test';
import {
  expiredTrash,
  selectedPath,
  trashGit,
  trashGitRefusal,
  trashRelative,
  TRASH_MAX_AGE_MS,
} from '../../daemon/lib/safe-trash.ts';
import { trashPaths, type TrashPathsPorts } from '../../daemon/lib/trash-paths.ts';

for (const path of [
  '',
  '.',
  './',
  '..',
  '../a',
  'a/../b',
  '/work',
  '/work2/a',
  '/elsewhere/a',
  '.git',
  'a/.GIT/config',
  '.fy-trash/a',
  'a/.fy-trash/x',
  'bad\0name',
])
  test(`protected trash path ${JSON.stringify(path)} refuses`, () =>
    expect(trashRelative('/work', path)).toBeUndefined());
test('a work folder must be an absolute, non-root directory', () => {
  expect(trashRelative('/', 'file')).toBeUndefined();
  expect(trashRelative('relative', 'file')).toBeUndefined();
});
test('relative and absolute contained paths keep their original hierarchy', () => {
  expect(trashRelative('/work/', '/work/a/b')).toBe('a/b');
  expect(trashRelative('/work', './a//b/')).toBe('a/b');
  expect(selectedPath('a', 'ab')).toBe(false);
});
test('only command-shaped batch names older than seven days expire', () => {
  const made = 1800000000000;
  const name = `${made}-0123456789abcdef0123456789abcdef`;
  expect(expiredTrash(name, made + TRASH_MAX_AGE_MS)).toBe(false);
  expect(expiredTrash(name, made + TRASH_MAX_AGE_MS + 1)).toBe(true);
  for (const invalid of [
    'old',
    `${made}-wrong`,
    `${made}-0123456789abcdef0123456789abcdef/child`,
    `0-0123456789abcdef0123456789abcdef`,
  ])
    expect(expiredTrash(invalid, made + 1e10)).toBe(false);
  expect(expiredTrash(name, Number.NaN)).toBe(false);
  expect(expiredTrash(name, made - 1)).toBe(false);
});
const hash = 'a'.repeat(40);
const status = (path: string) => `1 .M N... 100644 100644 100644 ${hash} ${hash} ${path}\0`;
test('Git parser keeps dirty and submodule paths separate and strips the work-folder prefix', () => {
  const parsed = trashGit(
    `${status('src/a')}${status('outside')}? src/new\0! src/cache\0! src/deps/\0! outside/\0`,
    `100644 ${hash} 0\ta\0` + `160000 ${hash} 0\tmodule\0`,
    'src/',
  );
  expect(parsed).toEqual({ dirty: ['a'], ignoredFolders: ['deps'], submodules: ['module'] });
  expect(trashGitRefusal(parsed!, 'a')).toContain('commit or stash');
  expect(trashGitRefusal(parsed!, 'module/file')).toContain('submodule');
  expect(trashGitRefusal(parsed!, 'safe')).toBeUndefined();
});
test('renames keep both dirty names, including spaces, and unmerged entries refuse', () => {
  const raw = `2 R. N... 100644 100644 100644 ${hash} ${hash} R100 src/new name\0src/old name\0`;
  expect(trashGit(raw, '', 'src/')?.dirty).toEqual(['new name', 'old name']);
  expect(trashGit(raw.replace('src/old name', 'elsewhere'), '', 'src/')?.dirty).toEqual(['new name']);
  expect(trashGit(`u UU N... 100644 100644 100644 100644 ${hash} ${hash} ${hash} conflict\0`, '', '')?.dirty).toEqual([
    'conflict',
  ]);
});
for (const [raw, stages] of [
  ['cut', ''],
  ['', 'cut'],
  ['unknown\0', ''],
  ['1 x\0', ''],
  [`2 R. N... 100644 100644 100644 ${hash} ${hash} R100 to\0`, ''],
  [`2 R. N... 100644 100644 100644 ${hash} ${hash} R100 to\0\0`, ''],
  ['', 'unknown\0'],
] as const)
  test('an incomplete or unknown Git answer is never clean', () => expect(trashGit(raw, stages, '')).toBeUndefined());

function fixture() {
  const calls: string[] = [];
  const ports: TrashPathsPorts = {
    folder: '/work',
    inspect: async path => {
      calls.push(`inspect:${path}`);
      return `proof:${path}`;
    },
    collect: async () => {
      calls.push('collect');
    },
    prepare: async batch => {
      calls.push(`prepare:${batch}`);
    },
    batch: () => 'batch',
    move: async (path, batch, proof) => {
      calls.push(`move:${path}:${batch}:${proof}`);
    },
  };
  return { calls, ports };
}
test('every selection is checked before moving, and retained locations are printed in the answer', async () => {
  const f = fixture();
  expect(await trashPaths(f.ports, ['a', '/work/src/b'])).toEqual({
    moved: [
      { path: 'a', trash: '/work/.fy-trash/batch/a' },
      { path: '/work/src/b', trash: '/work/.fy-trash/batch/src/b' },
    ],
    refused: [],
  });
  expect(f.calls).toEqual([
    'inspect:a',
    'inspect:src/b',
    'prepare:batch',
    'move:a:batch:proof:a',
    'move:src/b:batch:proof:src/b',
    'collect',
  ]);
});
test('protected, duplicate and overlapping selections never reach the disk', async () => {
  const f = fixture();
  const answer = await trashPaths(f.ports, ['..', 'a', 'a/b', 'c', 'c']);
  expect(answer.moved).toEqual([]);
  expect(answer.refused).toHaveLength(5);
  expect(f.calls).toEqual(['collect']);
});
test('each inspection and move refusal names its own path; successful siblings remain retained', async () => {
  const f = fixture();
  const answer = await trashPaths(
    {
      ...f.ports,
      inspect: async path => {
        if (path === 'dirty') throw new Error('commit or stash it first');
        if (path === 'unknown') throw undefined;
        return path;
      },
      move: async path => {
        if (path === 'changed') throw new Error('changed');
      },
    },
    ['dirty', 'unknown', 'changed', 'safe'],
  );
  expect(answer.refused.map(row => row.path)).toEqual(['dirty', 'unknown', 'changed']);
  expect(answer.refused[0]?.reason).toContain('commit or stash');
  expect(answer.refused[1]?.reason).toContain('could not prove');
  expect(answer.moved).toEqual([{ path: 'safe', trash: '/work/.fy-trash/batch/safe' }]);
});
test('an unreadable old trash never fails a new move; a failed preparation still refuses before moving', async () => {
  const f = fixture();
  expect(
    await trashPaths(
      {
        ...f.ports,
        collect: async () => {
          throw new Error('unreadable');
        },
      },
      ['a'],
    ),
  ).toMatchObject({ moved: [{ path: 'a' }], refused: [] });
  f.calls.length = 0;
  await expect(
    trashPaths(
      {
        ...f.ports,
        prepare: async () => {
          throw new Error('changed');
        },
      },
      ['a'],
    ),
  ).rejects.toThrow('changed');
  expect(f.calls.some(call => call.startsWith('move:'))).toBe(false);
});

test('a missing or unreadable move outcome is unconfirmed, with its batch path, never falsely refused', async () => {
  for (const outcome of ['missing', 'uncertain'] as const) {
    const f = fixture();
    f.ports.move = async () => outcome;
    const answer = await trashPaths(f.ports, ['a']);
    expect(answer.moved).toEqual([]);
    expect(answer.refused).toEqual([]);
    expect(answer.uncertain?.[0]).toMatchObject({ path: 'a', trash: '/work/.fy-trash/batch/a' });
    expect(answer.uncertain?.[0]?.reason).toContain('/work/.fy-trash/batch');
    if (outcome === 'missing') expect(answer.uncertain?.[0]?.reason).toContain('source is gone');
  }
});
