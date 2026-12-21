import { describe, expect, it } from 'bun:test';
import {
  blockedLine,
  pulledLine,
  removedEverythingSentence,
  removeEverything,
  removeEverythingQuestion,
} from '../../../../app/features/shared/publisher-pulls-model.ts';
import { installRecord } from '../support/registry-views.ts';

const item = (name: string, machine = 'Studio laptop', kind: 'skill' | 'mcp' = 'skill') => ({
  machine: { name: machine },
  install: installRecord(kind, name),
});

describe('what remove-everything says', () => {
  it('names each thing, and the machine only when there are several', () => {
    expect(pulledLine(item('pdf-tools'), false)).toBe('pdf-tools · Skill on this machine');
    expect(pulledLine(item('acme', 'Box', 'mcp'), true)).toBe('acme · MCP server on Box');
  });

  it('asks in the singular and the plural', () => {
    expect(removeEverythingQuestion('Studio', 1)).toBe('Remove 1 item from Studio?');
    expect(removeEverythingQuestion('Studio', 3)).toBe('Remove 3 items from Studio?');
  });

  it('says what was removed, or that nothing was', () => {
    expect(removedEverythingSentence('Studio', { removed: 0, notes: [], failures: [] })).toBe(
      'Nothing was removed from Studio.',
    );
    expect(removedEverythingSentence('Studio', { removed: 1, notes: [], failures: [] })).toBe(
      'Removed 1 item from Studio.',
    );
    expect(removedEverythingSentence('Studio', { removed: 2, notes: [], failures: [] })).toBe(
      'Removed 2 items from Studio.',
    );
  });

  it('says where a block is', () => {
    expect(blockedLine('Studio', [], false)).toBe('');
    expect(blockedLine('Studio', ['Laptop'], false)).toBe('Plugins from Studio are blocked on this machine.');
    expect(blockedLine('Studio', ['Laptop', 'Box'], true)).toBe('Plugins from Studio are blocked on Laptop and Box.');
  });
});

describe('removing everything', () => {
  it('removes each one the ordinary way, in order, and keeps what the removal said about edits', async () => {
    const seen: string[] = [];
    const result = await removeEverything(
      [item('a'), item('b')],
      false,
      async ({ install }) => {
        seen.push(install.provenance.name);
        return {
          installId: install.installId,
          provenance: install.provenance,
          destination: install.destination,
          ...(install.provenance.name === 'b' ? { notes: ['SKILL.md was edited, so it was left.'] } : {}),
        };
      },
      () => 'unused',
    );
    expect(seen).toEqual(['a', 'b']);
    expect(result).toEqual({
      removed: 2,
      notes: ['b · Skill on this machine: SKILL.md was edited, so it was left.'],
      failures: [],
    });
  });

  it('goes on past one that fails, and says which and why', async () => {
    const result = await removeEverything(
      [item('a'), item('b')],
      false,
      async ({ install }) => {
        if (install.provenance.name === 'a') throw new Error('boom');
        return { installId: install.installId, provenance: install.provenance, destination: install.destination };
      },
      () => 'That install is already gone.',
    );
    expect(result.removed).toBe(1);
    expect(result.failures).toEqual(['a · Skill on this machine: That install is already gone.']);
  });
});
