// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/truncation.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_BYTES, MAX_LINES, createSpill } from '../../../agent/tools/truncate.ts';

const dirs: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-spill-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('output bound', () => {
  test('the limits are 2000 lines and 50 KiB', () => {
    expect([MAX_LINES, MAX_BYTES]).toEqual([2000, 51200]);
  });

  test('short output is returned unchanged and nothing is written', async () => {
    const spill = createSpill(home());
    expect(await spill.output('a\nb')).toEqual({ content: 'a\nb', truncated: false });
  });

  test('too many lines: the head, a count, and the saved file', async () => {
    const h = home();
    const spill = createSpill(h);
    const text = Array.from({ length: 2500 }, (_, i) => `line${i}`).join('\n');
    const out = await spill.output(text);
    expect(out.truncated).toBe(true);
    if (!out.truncated) return;
    expect(out.content).toContain('line1999');
    expect(out.content).not.toContain('line2000');
    expect(out.content).toContain('...500 lines truncated...');
    expect(out.content).toContain(`Full output saved to: ${out.outputPath}`);
    expect(out.content).toContain('Use Grep to search the full content or Read with offset/limit');
    expect(readFileSync(out.outputPath, 'utf8')).toBe(text);
    expect(out.outputPath.startsWith(join(h, 'tool-output'))).toBe(true);
    expect(statSync(out.outputPath).mode & 0o777).toBe(0o600);
  });

  test('too many bytes: cut in whole lines and counted in bytes', async () => {
    const spill = createSpill(home());
    const text = Array.from({ length: 100 }, () => 'x'.repeat(1000)).join('\n');
    const out = await spill.output(text);
    expect(out.truncated).toBe(true);
    expect(out.content).toContain('bytes truncated...');
    expect(Buffer.byteLength(out.content.split('\n\n...')[0] as string)).toBeLessThanOrEqual(MAX_BYTES);
  });

  test('tail direction keeps the end', async () => {
    const spill = createSpill(home());
    const text = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    const out = await spill.output(text, { maxLines: 5, direction: 'tail' });
    expect(out.content.startsWith('...25 lines truncated...')).toBe(true);
    expect(out.content.endsWith('l25\nl26\nl27\nl28\nl29')).toBe(true);
  });

  test('files older than 7 days are swept on the next spill', async () => {
    const h = home();
    const dir = join(h, 'tool-output');
    mkdirSync(dir, { recursive: true });
    const old = join(dir, 'tool_old');
    const fresh = join(dir, 'tool_fresh');
    writeFileSync(old, 'x');
    writeFileSync(fresh, 'y');
    const longAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    utimesSync(old, longAgo, longAgo);
    const spill = createSpill(h);
    await spill.write('new');
    // The sweep runs behind the write: turn the event loop until the old file is gone, never sleep.
    for (let turn = 0; turn < 2_000 && Bun.file(old).size !== 0; turn += 1)
      await new Promise<void>(resolve => setImmediate(resolve));
    expect(Bun.file(old).size).toBe(0);
    expect(await Bun.file(fresh).exists()).toBe(true);
  });
});
