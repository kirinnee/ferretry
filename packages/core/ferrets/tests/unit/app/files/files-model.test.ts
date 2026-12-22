import { describe, expect, it } from 'bun:test';
import { isOpenablePath } from '../../../../contract/file-reference.ts';
import {
  UNOPENABLE_NAME_REASON,
  crumbs,
  entryRefusal,
  formatBytes,
  isMarkdownPath,
  isPlumbingMeta,
  joinRel,
  normalizeRel,
  parseUnifiedDiff,
  renderableDiffLines,
  sortFsEntries,
  statusChip,
} from '../../../../app/features/files/files-model.ts';

describe('files model', () => {
  it('normalizes navigation without rewriting unsupported daemon paths into another file', () => {
    expect(normalizeRel('/src//lib/../  file.ts')).toBe('src/  file.ts');
    expect(joinRel('src/lib', '../index.ts')).toBe('src/index.ts');
    expect(isOpenablePath('src/a\\b.ts')).toBeFalse();
    expect(entryRefusal({ name: 'a\\b.ts', type: 'file' })).toBe(UNOPENABLE_NAME_REASON);
    expect(entryRefusal({ name: '.env', type: 'dir', denied: true })).toContain('denylisted');
  });

  it('opens an ignored Markdown FILE and keeps every other ignored row closed', () => {
    for (const name of ['NOTES.md', 'a.mdx', 'b.markdown', 'C.MD'])
      expect(entryRefusal({ name, type: 'file', ignored: true })).toBeNull();
    expect(entryRefusal({ name: 'out.txt', type: 'file', ignored: true })).toContain('gitignored');
    expect(entryRefusal({ name: 'docs.md', type: 'dir', ignored: true })).toContain('gitignored');
    expect(entryRefusal({ name: 'x.md', type: 'symlink', ignored: true })).toContain('symlink');
    // Denied wins over everything, and a name that is only an extension is not a Markdown name.
    expect(entryRefusal({ name: 'a.md', type: 'file', ignored: true, denied: true })).toContain('denylisted');
    expect(entryRefusal({ name: '.md', type: 'file', ignored: true })).toContain('gitignored');
  });

  it('keeps tree/list ordering, crumbs, markdown detection and byte formatting stable', () => {
    expect(
      sortFsEntries([
        { name: 'z2', type: 'file' },
        { name: 'z10', type: 'file' },
        { name: 'src', type: 'dir' },
      ]).map(row => row.name),
    ).toEqual(['src', 'z2', 'z10']);
    expect(crumbs('src/lib')).toEqual([
      { label: 'root', path: '' },
      { label: 'src', path: 'src' },
      { label: 'lib', path: 'src/lib' },
    ]);
    expect(isMarkdownPath('README.MDX')).toBeTrue();
    expect(formatBytes(1024)).toBe('1.0 KB');
  });

  it('renders porcelain details in both the chip and accessible row label', () => {
    const chip = statusChip('MM');
    expect(chip).toMatchObject({ code: 'M', label: 'Modified', detail: 'staged and unstaged' });
    expect(statusChip('AA')).toMatchObject({ code: 'U', detail: 'unmerged' });
  });

  it('shows a status letter git has no name for as a neutral change, keeping the staged detail', () => {
    expect(statusChip('Z ')).toEqual({ code: 'Z', label: 'Changed', tone: 'neutral', detail: 'staged' });
    expect(statusChip('ZY')).toEqual({ code: 'ZY', label: 'Changed', tone: 'neutral', detail: 'staged and unstaged' });
  });

  it('parses hunk content that resembles file headers and hides plumbing only', () => {
    const parsed = parseUnifiedDiff(
      'diff --git a/a b/a\nindex abcd..ef01 100644\n--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n---\n+++\n',
    );
    expect(parsed).toMatchObject({ added: 1, removed: 1, binary: false });
    expect(parsed.lines.filter(line => line.kind === 'del')[0]).toMatchObject({ text: '--', oldNo: 1 });
    expect(parsed.lines.filter(line => line.kind === 'add')[0]).toMatchObject({ text: '++', newNo: 1 });
    expect(renderableDiffLines(parsed).map(line => line.text)).toEqual(['@@ -1,2 +1,2 @@', '--', '++']);
  });
  it('handles binary, malformed and capped diffs plus display formatter boundaries', () => {
    const binary = parseUnifiedDiff('Binary files a and b differ\n\\ No newline at end of file', 1);
    expect(binary).toMatchObject({ binary: true, truncated: true, total: 2 });
    expect(parseUnifiedDiff('@@ nonsense\nplain').lines.map(line => line.kind)).toEqual(['hunk', 'ctx']);
    expect(isPlumbingMeta({ kind: 'meta', text: 'index abcd..0123' })).toBeTrue();
    expect(formatBytes(10 * 1024 * 1024 * 1024)).toBe('10 GB');
    expect(formatBytes(-1)).toBe('');
  });
});
