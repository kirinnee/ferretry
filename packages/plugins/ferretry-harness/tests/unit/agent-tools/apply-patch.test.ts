// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/apply_patch.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deriveNewContentsFromChunks, parsePatch } from '../../../agent/tools/patch.ts';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

describe('the grammar', () => {
  test('add, update with move, delete, in one envelope', () => {
    const { hunks } = parsePatch(`*** Begin Patch
*** Add File: hello.txt
+Hello
+world
*** Update File: src/app.py
*** Move to: src/main.py
@@ def greet():
-print("Hi")
+print("Hello, world!")
*** Delete File: obsolete.txt
*** End Patch`);
    expect(hunks).toEqual([
      { type: 'add', path: 'hello.txt', contents: 'Hello\nworld' },
      {
        type: 'update',
        path: 'src/app.py',
        move_path: 'src/main.py',
        chunks: [
          {
            old_lines: ['print("Hi")'],
            new_lines: ['print("Hello, world!")'],
            change_context: 'def greet():',
            is_end_of_file: undefined,
          },
        ],
      },
      { type: 'delete', path: 'obsolete.txt' },
    ]);
  });

  test('a heredoc wrapper is stripped; missing markers are refused', () => {
    expect(parsePatch("cat <<'EOF'\n*** Begin Patch\n*** Delete File: a\n*** End Patch\nEOF").hunks).toHaveLength(1);
    expect(() => parsePatch('*** Delete File: a')).toThrow('missing Begin/End markers');
  });

  test('chunks apply with the four seek passes (exact, rstrip, trim, unicode)', () => {
    const chunk = (old: string, neu: string) => [{ old_lines: [old], new_lines: [neu] }];
    expect(deriveNewContentsFromChunks('f', chunk('b', 'B'), 'a\nb\nc\n').content).toBe('a\nB\nc\n');
    expect(deriveNewContentsFromChunks('f', chunk('b', 'B'), 'a\nb   \nc\n').content).toBe('a\nB\nc\n');
    expect(deriveNewContentsFromChunks('f', chunk('b', 'B'), 'a\n   b\nc\n').content).toBe('a\nB\nc\n');
    expect(deriveNewContentsFromChunks('f', chunk('say "hi"', 'say "yo"'), 'say “hi”\n').content).toBe('say "yo"\n');
    expect(() => deriveNewContentsFromChunks('f', chunk('zzz', 'y'), 'a\n')).toThrow('Failed to find expected lines');
  });

  test('End of File anchors the match at the end', () => {
    const chunks = [{ old_lines: ['x'], new_lines: ['END'], is_end_of_file: true }];
    expect(deriveNewContentsFromChunks('f', chunks, 'x\nmid\nx\n').content).toBe('x\nmid\nEND\n');
  });
});

describe('apply_patch', () => {
  test('adds, updates, moves and deletes, and says what it did', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'u.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(rig.cwd, 'm.txt'), 'keep\nold\n');
    writeFileSync(join(rig.cwd, 'gone.txt'), 'bye\n');
    const out = await rig.call('apply_patch', {
      patchText: `*** Begin Patch
*** Add File: sub/new.txt
+fresh
*** Update File: u.txt
@@
 one
-two
+TWO
 three
*** Update File: m.txt
*** Move to: moved/m.txt
@@
-old
+new
*** Delete File: gone.txt
*** End Patch`,
    });
    expect(out).toEqual({
      ok: true,
      text: 'Success. Updated the following files:\nA sub/new.txt\nM u.txt\nM moved/m.txt\nD gone.txt',
    });
    expect(readFileSync(join(rig.cwd, 'sub/new.txt'), 'utf8')).toBe('fresh\n');
    expect(readFileSync(join(rig.cwd, 'u.txt'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(readFileSync(join(rig.cwd, 'moved/m.txt'), 'utf8')).toBe('keep\nnew\n');
    expect(existsSync(join(rig.cwd, 'm.txt'))).toBe(false);
    expect(existsSync(join(rig.cwd, 'gone.txt'))).toBe(false);
  });

  test('verification failures name the problem and write nothing', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.cwd, 'u.txt'), 'one\n');
    const bad = await rig.call('apply_patch', {
      patchText: '*** Begin Patch\n*** Add File: first.txt\n+x\n*** Update File: u.txt\n@@\n-nope\n+yes\n*** End Patch',
    });
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain('apply_patch verification failed');
    expect(existsSync(join(rig.cwd, 'first.txt'))).toBe(false);
    expect((await rig.call('apply_patch', { patchText: '*** Begin Patch\n*** End Patch' })).text).toBe(
      'patch rejected: empty patch',
    );
    expect((await rig.call('apply_patch', { patchText: 'nonsense' })).text).toContain('missing Begin/End markers');
    expect(
      (
        await rig.call('apply_patch', {
          patchText: '*** Begin Patch\n*** Update File: ghost.txt\n@@\n-a\n+b\n*** End Patch',
        })
      ).text,
    ).toContain('Failed to read file to update');
    expect(
      (await rig.call('apply_patch', { patchText: '*** Begin Patch\n*** Delete File: ghost.txt\n*** End Patch' })).text,
    ).toContain('Failed to read file to delete');
  });
});
