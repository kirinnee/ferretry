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
describe('instance state: opener, ended, in use', () => {
  it('keeps opener and in-use, and tells subscribers when a running tab ends or starts being used', () => {
    // Arrange
    const subject = new WorkspaceInstances();
    let changes = 0;
    subject.subscribe(() => {
      changes += 1;
    });
    subject.open({ ...tab, opener: 'Kit', inUse: true });
    // Act
    subject.open({ ...tab, opener: 'Kit', inUse: true });
    subject.open({ ...tab, opener: 'Kit', inUse: true, state: 'ended' });
    // Assert
    expect(changes).toBe(2);
    expect(subject.list()[0]).toMatchObject({ opener: 'Kit', inUse: true, state: 'ended' });
  });
  it('treats a missing state and a missing in-use flag as running and free (no change event)', () => {
    // Arrange
    const subject = new WorkspaceInstances();
    let changes = 0;
    subject.open(tab);
    subject.subscribe(() => {
      changes += 1;
    });
    // Act
    subject.open({ ...tab, state: 'running', inUse: false });
    // Assert
    expect(changes).toBe(0);
  });
  it('runs the plugin close once when the row and the grid both press ✕ before it finishes', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    let release: () => void = () => {};
    let calls = 0;
    subject.open(tab, {
      select: () => {},
      close: () =>
        new Promise<void>(resolve => {
          calls += 1;
          release = resolve;
        }),
    });
    // Act
    const first = subject.close(tab.key);
    const second = subject.close(tab.key);
    release();
    await Promise.all([first, second]);
    // Assert
    expect(calls).toBe(1);
    expect(subject.list()).toEqual([]);
  });
  it('allows a second close after a declined one', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    const answers = [false, true];
    let calls = 0;
    subject.open(tab, { select: () => {}, close: () => answers[calls++] });
    // Act
    await subject.close(tab.key);
    await subject.close(tab.key);
    // Assert
    expect(calls).toBe(2);
    expect(subject.list()).toEqual([]);
  });
});
