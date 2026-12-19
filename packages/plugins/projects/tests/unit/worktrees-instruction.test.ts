import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { buildSnapshot } from '@ferretry/kernel/host';
import manifest from '../../manifest.ts';

/** The words that steer a ferret to the project's worktree root (`instructions/worktrees.md`, docs/project-worktrees.md). */
const PACKAGE = join(import.meta.dir, '../..');
const read = (path: string): string | undefined => readFileSync(join(PACKAGE, path), 'utf8');

const TEXT = read('instructions/worktrees.md')?.trim() ?? '';

describe('the worktrees instruction', () => {
  test('is declared once, for every role, with no harness named so Claude AND Codex both get it', () => {
    expect(manifest.instructions?.filter(entry => entry.id === 'worktrees')).toEqual([
      { id: 'worktrees', text: 'instructions/worktrees.md', when: { role: 'any' } },
    ]);
  });

  test('is one short line that names the fork verb with --project and the adopt verb', () => {
    expect(TEXT.length).toBeLessThan(400);
    expect(TEXT).not.toContain('\n');
    expect(TEXT).toContain('fy worktree fork <branch> --project <project-name>');
    expect(TEXT).toContain('fy worktree adopt <path>');
    expect(TEXT).toContain('fy project list');
    expect(TEXT).toContain('--from <path>');
    expect(TEXT).toContain('only picks the project');
    expect(TEXT).toContain('the repository decides');
  });

  test('the project verb it names is one Projects declares', () => {
    expect(manifest.actions.cli.map(decl => decl.verb)).toContain('project list');
  });

  test('the real snapshot built from this manifest and the real file carries it, unfiltered', () => {
    const snapshot = buildSnapshot([manifest], [], (plugin, path) => (plugin === 'projects' ? read(path) : undefined));
    const entry = snapshot.instructions.find(each => each.id === 'worktrees');
    expect(String(entry?.plugin)).toBe('projects');
    expect(entry?.when).toEqual({ role: 'any' });
    expect(entry?.text.trim()).toBe(TEXT);
  });
});
