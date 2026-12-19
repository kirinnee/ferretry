import { describe, expect, it } from 'bun:test';
import { WorkspaceInstances } from '../../../src/shell/workspace-instances.ts';

const tab = { key: 'terminals.terminals:dev', panel: 'terminals.terminals', label: 'dev' };
describe('per-ferret instance tabs', () => {
  it('numbers requests across layouts and consumes each once per action and ferret', () => {
    // Arrange
    const subject = new WorkspaceInstances();
    const other = new WorkspaceInstances();
    // Act / Assert
    const first = subject.nextRequest();
    expect(subject.claimIntent('new-terminal', first)).toBe(true);
    expect(subject.claimIntent('new-terminal', first)).toBe(false);
    expect(subject.claimIntent('new-page', first)).toBe(true);
    expect(subject.nextRequest()).toBe(2);
    expect(other.claimIntent('new-terminal', first)).toBe(true);
  });
  it('opens once, updates the label and lists in opening order', () => {
    // Arrange
    const subject = new WorkspaceInstances();
    // Act
    subject.open(tab);
    subject.open({ ...tab, key: 'other', label: 'other' });
    subject.open({ ...tab, label: 'renamed' });
    // Assert
    expect(subject.list().map(item => item.label)).toEqual(['renamed', 'other']);
  });
  it('selects the instance and closes its real resource before removing it', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    const calls: string[] = [];
    subject.open(tab, {
      select: () => calls.push('select'),
      close: () => {
        calls.push('close');
      },
    });
    // Act
    subject.select(tab.key);
    await subject.close(tab.key);
    // Assert
    expect(calls).toEqual(['select', 'close']);
    expect(subject.list()).toEqual([]);
    expect(subject.active()).toBe('');
  });
  it('keeps a refused close and leaves another ferret untouched', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    const other = new WorkspaceInstances();
    subject.open(tab, {
      select: () => {},
      close: async () => {
        throw new Error('in use');
      },
    });
    other.open(tab);
    // Act / Assert
    await expect(subject.close(tab.key)).rejects.toThrow('in use');
    expect(subject.list()).toEqual([tab]);
    subject.remove(tab.key);
    expect(other.list()).toEqual([tab]);
  });
  it('keeps the tab, without an error, when the panel declines the close', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    subject.open(tab, { select: () => {}, close: () => false });
    // Act
    await subject.close(tab.key);
    // Assert
    expect(subject.list()).toEqual([tab]);
  });
  it('notifies subscribers, preserves snapshots on unchanged reads and selects the neighbour on close', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    let changes = 0;
    const stop = subject.subscribe(() => {
      changes += 1;
    });
    subject.open(tab);
    const snapshot = subject.list();
    // Act
    subject.open(tab);
    expect(subject.list()).toBe(snapshot);
    subject.open({ ...tab, key: 'second' });
    subject.select(tab.key);
    await subject.close(tab.key);
    stop();
    subject.remove('absent');
    // Assert
    expect(subject.active()).toBe('second');
    expect(changes).toBe(4);
  });
});
