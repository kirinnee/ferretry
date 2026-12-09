// The branches the ported suites do not reach: stray lines in a patch, escapes, a fake ripgrep that fails or
// lies, an unreadable folder, a WebP header, a dangling link. Each case states the behaviour it pins.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EscapeNormalizedReplacer,
  WhitespaceNormalizedReplacer,
  replace,
} from '../../../agent/tools/edit-replacers.ts';
import { deriveNewContentsFromChunks, parsePatch } from '../../../agent/tools/patch.ts';
import { createSearcher } from '../../../agent/tools/search.ts';
import type { Fence } from '../../../agent/tools/fence.ts';
import { listSkills } from '../../../agent/tools/index.ts';
import { createSpill } from '../../../agent/tools/truncate.ts';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

const addSkill = (home: string, dir: string, text: string): void => {
  mkdirSync(join(home, 'skills', dir), { recursive: true });
  writeFileSync(join(home, 'skills', dir, 'SKILL.md'), text);
};

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-gaps-'));
  scratch.push(dir);
  return dir;
};

describe('patch grammar', () => {
  test('a stray line between hunks, and one before the first chunk, is skipped', () => {
    const { hunks } = parsePatch('*** Begin Patch\nstray\n*** Update File: f.txt\nnoise\n@@\n-a\n+b\n*** End Patch');
    expect(hunks).toEqual([
      { type: 'update', path: 'f.txt', move_path: undefined, chunks: [{ old_lines: ['a'], new_lines: ['b'] }] },
    ]);
  });
});

describe('patch application', () => {
  test('an envelope with no hunk in it is refused, by the tool', async () => {
    const rig = makeRig();
    const out = await rig.call('apply_patch', { patchText: '*** Begin Patch\nhello\n*** End Patch' });
    expect(out.ok).toBe(false);
    expect(out.text).toContain('no hunks found');
  });

  const chunk = (c: object) => [c as { old_lines: string[]; new_lines: string[] }];

  test('a context line moves the search forward, and a missing one is named', () => {
    const chunks = chunk({ old_lines: ['b'], new_lines: ['B'], change_context: 'a' });
    expect(deriveNewContentsFromChunks('f', chunks, 'b\na\nb\n').content).toBe('b\na\nB\n');
    expect(() =>
      deriveNewContentsFromChunks('f', chunk({ old_lines: ['b'], new_lines: [], change_context: 'q' }), 'b\n'),
    ).toThrow("Failed to find context 'q'");
  });

  test('a chunk with no old lines inserts at the end, before the final blank line', () => {
    expect(deriveNewContentsFromChunks('f', chunk({ old_lines: [], new_lines: ['z'] }), 'a\n').content).toBe('a\nz\n');
    expect(deriveNewContentsFromChunks('f', chunk({ old_lines: [], new_lines: ['z'] }), '').content).toBe('z\n');
    expect(deriveNewContentsFromChunks('f', chunk({ old_lines: [], new_lines: ['z'] }), 'a\n\n').content).toBe(
      'a\nz\n',
    );
  });

  test('a trailing blank old line that the file lacks is retried without it', () => {
    const chunks = chunk({ old_lines: ['b', ''], new_lines: ['c', ''] });
    expect(deriveNewContentsFromChunks('f', chunks, 'a\nb').content).toBe('a\nc\n');
  });

  test('an end-of-file anchor that does not match at the end falls back to the first match', () => {
    const chunks = chunk({ old_lines: ['x'], new_lines: ['X'], is_end_of_file: true });
    expect(deriveNewContentsFromChunks('f', chunks, 'x\nmid\n').content).toBe('X\nmid\n');
  });
});

describe('edit replacers', () => {
  test('whitespace-normalized: a multi-line block matches across different spacing', () => {
    expect([...WhitespaceNormalizedReplacer('a  b\nc   d\ne\n', 'a b\nc d')]).toEqual(['a  b\nc   d']);
  });

  test('escape-normalized: every escape the model may write is read as its character', () => {
    const find = '\\n\\t\\r\\\'\\"\\`\\\\\\\n\\$';
    const real = '\n\t\r\'"`\\\n$';
    expect([...EscapeNormalizedReplacer(`x${real}y`, find)]).toContain(real);
    expect([...EscapeNormalizedReplacer('plain', '\\q')]).toEqual([]);
  });

  test('a span far larger than oldString is refused rather than replaced', () => {
    const content = `a${' '.repeat(600)}b\nc d\n`;
    expect(() => replace(content, 'a b\nc d', 'new')).toThrow('Refusing replacement');
  });
});

describe('ripgrep engine, with a fake ripgrep', () => {
  const fake = (body: string): string => {
    const file = join(tmp(), 'rg');
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const signal = new AbortController().signal;

  test('a ripgrep that cannot start is an error, not a hang', async () => {
    const searcher = createSearcher(join(tmp(), 'missing-rg'));
    await expect(searcher.glob(tmp(), '*', 10, signal)).rejects.toThrow();
  });

  test('a failing ripgrep says what it printed, for glob and for grep', async () => {
    const searcher = createSearcher(fake('echo boom >&2; exit 3'));
    await expect(searcher.glob(tmp(), '*', 10, signal)).rejects.toThrow('boom');
    await expect(searcher.grep(tmp(), { pattern: 'x', limit: 10 }, signal)).rejects.toThrow('boom');
  });

  test('lines that are not match records are ignored', async () => {
    const lines = [
      'not json',
      '{"type":"begin","data":{}}',
      '{"type":"match"}',
      '{"type":"match","data":{"path":{"text":5},"lines":{"text":"x"},"line_number":1}}',
      '{"type":"match","data":{"path":{"text":"./a.txt"},"lines":{"text":"hit\\n"},"line_number":4}}',
    ];
    const searcher = createSearcher(fake(`cat <<'EOF'\n${lines.join('\n')}\nEOF`));
    expect(await searcher.grep(tmp(), { pattern: 'hit', limit: 10 }, signal)).toEqual([
      { path: 'a.txt', line: 4, text: 'hit' },
    ]);
  });

  test('the fallback walk of a folder that is not there finds nothing', async () => {
    expect(await createSearcher(false).glob(join(tmp(), 'gone'), '*', 10, signal)).toEqual([]);
  });
});

describe('files and folders', () => {
  test('a WebP image is named as an image', async () => {
    const rig = makeRig();
    const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0]);
    writeFileSync(join(rig.cwd, 'p.webp'), webp);
    expect((await rig.call('read', { filePath: 'p.webp' })).text).toContain('Cannot read image file');
  });

  test('a RIFF file that is not WebP is just a binary file', async () => {
    const rig = makeRig();
    writeFileSync(
      join(rig.cwd, 'r.bin'),
      Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0, 0]),
    );
    expect((await rig.call('read', { filePath: 'r.bin' })).text).not.toContain('Cannot read image file');
  });

  test('a path the system cannot resolve is named, not guessed at', async () => {
    const rig = makeRig();
    const out = await rig.call('read', { filePath: 'x'.repeat(300) });
    expect(out.ok).toBe(false);
    expect(out.text).toContain('Cannot resolve path');
  });

  test('a skill the fence will not read is not offered', async () => {
    const rig = makeRig();
    addSkill(rig.home, 'a', '---\nname: alpha\n---\nbody');
    const fence = {
      resolveRead: async () => {
        throw new Error('fenced');
      },
    } as unknown as Fence;
    expect(await listSkills({ home: rig.home }, fence)).toEqual([]);
  });

  test('a SKILL.md with no name, at the root of the skills folder, is not offered', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.home, 'skills'), { recursive: true });
    writeFileSync(join(rig.home, 'skills/SKILL.md'), '---\ndescription: nameless\n---\nbody');
    expect(await listSkills({ home: rig.home })).toEqual([]);
  });

  test('truncating from the tail stops at the byte limit', async () => {
    const out = await createSpill(join(tmp(), 'h')).output(`${'x'.repeat(30)}\n${'y'.repeat(30)}`, {
      maxBytes: 40,
      direction: 'tail',
    });
    expect(out.truncated).toBe(true);
    expect(out.content.endsWith('y'.repeat(30))).toBe(true);
    expect(out.content).not.toContain('xxxxx');
  });
});

describe('webfetch', () => {
  test('a network failure that is not a timeout is passed on', async () => {
    const rig = makeRig({
      fetch: (async () => {
        throw new Error('connection refused');
      }) as unknown as typeof fetch,
    });
    const out = await rig.call('webfetch', { url: 'https://example.com' });
    expect(out.ok).toBe(false);
    expect(out.text).toContain('connection refused');
  });
});
