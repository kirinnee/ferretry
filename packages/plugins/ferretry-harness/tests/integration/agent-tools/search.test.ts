// The ripgrep engine behind grep and glob, against REAL children: `rg` itself, and scripts standing in for it. A unit test
// starts no process, so every case here needs this tier. The JavaScript fallback engine, which needs none, is the unit tier's
// (tests/unit/agent-tools/search.test.ts, coverage-gaps.test.ts, fence.test.ts).
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSearcher } from '../../../agent/tools/search.ts';
import { searchCases } from '../../support/search.cases.ts';
import { cleanupRigs, makeRig } from '../../unit/agent-tools/support.ts';

afterEach(cleanupRigs);

const RG = Bun.which('rg');
// The eight cases of tests/support/search.cases.ts on ripgrep. Without `rg` on PATH the rig would answer from the JavaScript
// fallback under this suite's name and nothing would be proved, so the suite is registered skipped instead.
searchCases({ name: 'ripgrep', ripgrep: RG ?? false, skip: RG === null });

describe.skipIf(RG === null)('the fence on the ripgrep engine', () => {
  // The case of tests/unit/agent-tools/fence.test.ts, on the engine that is a real child: not following a symlinked folder
  // out of the work folder is `rg`'s own behaviour.
  test('grep and glob refuse a search root outside; neither follows a symlinked folder out', async () => {
    const rig = makeRig();
    writeFileSync(join(rig.outside, 'needle.txt'), 'needle\n');
    symlinkSync(rig.outside, join(rig.cwd, 'dir'));
    writeFileSync(join(rig.cwd, 'here.txt'), 'nothing\n');
    expect((await rig.call('grep', { pattern: 'needle', path: rig.outside })).ok).toBe(false);
    expect((await rig.call('glob', { pattern: '*.txt', path: rig.outside })).ok).toBe(false);
    const grep = await rig.call('grep', { pattern: 'needle' });
    expect(grep.text).toBe('No files found');
    const glob = await rig.call('glob', { pattern: '*.txt' });
    expect(glob.text).toContain('here.txt');
    expect(glob.text).not.toContain('needle.txt');
  });
});

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-gaps-'));
  scratch.push(dir);
  return dir;
};

// The branches the ported suites do not reach: a fake ripgrep that cannot start, fails or lies. Each case states the
// behaviour it pins. The fake is a real script, started the way the engine starts `rg`.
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
});
