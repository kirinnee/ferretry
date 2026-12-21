import { describe, expect, it } from 'bun:test';
import {
  actOnEach,
  BLOCK_NOTE,
  blockedLine,
  incompleteLine,
  outcomeLines,
  scopeLine,
  uncheckedLine,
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

describe('what a publisher-wide action covers', () => {
  it('says it is the paired machines only, naming them', () => {
    expect(scopeLine(['Laptop', 'Box'])).toBe(
      'This covers only the machines this browser is paired with: Laptop and Box.',
    );
    expect(scopeLine([])).toContain('there are none');
  });

  it('names each machine it could not check, and says nothing when every one answered', () => {
    expect(uncheckedLine([])).toBe('');
    expect(uncheckedLine(['Box'])).toBe('Could not check Box, so what it holds is not listed here.');
    expect(uncheckedLine(['Box', 'Pi'])).toBe('Could not check Box and Pi, so what they hold is not listed here.');
  });

  it('does not say a tool with a code plugin is unaffected', () => {
    expect(BLOCK_NOTE).toContain('a tool that carries a code plugin');
    expect(BLOCK_NOTE).not.toContain('Skills and tools are not affected');
  });
});

describe('an act on each machine in turn', () => {
  const machines = [{ name: 'Laptop' }, { name: 'Box' }, { name: 'Pi' }];

  it('goes on past a machine that fails and reports each one', async () => {
    const seen: string[] = [];
    const outcomes = await actOnEach(
      machines,
      async machine => {
        seen.push(machine.name);
        if (machine.name === 'Box') throw new Error('offline');
      },
      () => 'Box did not answer.',
    );
    expect(seen).toEqual(['Laptop', 'Box', 'Pi']);
    expect(outcomeLines('block', outcomes)).toEqual([
      'Blocked on Laptop.',
      'Could not block on Box: Box did not answer.',
      'Blocked on Pi.',
    ]);
    expect(outcomeLines('unblock', [{ machine: 'Laptop', done: true }])).toEqual(['Unblocked on Laptop.']);
  });
});

describe('a block that did not park every plugin', () => {
  it('is reported per machine with the reason, never as a plain success', async () => {
    const outcomes = await actOnEach(
      [{ name: 'Laptop' }, { name: 'Box' }],
      async machine => (machine.name === 'Box' ? 2 : 0),
      () => 'no',
    );
    expect(outcomes).toEqual([
      { machine: 'Laptop', done: true },
      { machine: 'Box', done: true, incomplete: 2 },
    ]);
    expect(outcomeLines('block', outcomes)).toEqual([
      'Blocked on Laptop.',
      'Not fully blocked on Box: 2 plugins could not be stopped. Finish blocking asks it again, and it tries again when it starts.',
    ]);
    expect(incompleteLine('Pi', 1)).toBe(
      'Not fully blocked on Pi: 1 plugin could not be stopped. Finish blocking asks it again, and it tries again when it starts.',
    );
    expect(outcomeLines('unblock', [{ machine: 'Box', done: true, incomplete: 1 }])).toEqual([
      'Unblocked on Box, but 1 plugin could not be let go. It tries again when the machine starts.',
    ]);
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
