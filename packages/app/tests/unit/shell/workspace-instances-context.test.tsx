import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import {
  WorkspaceInstancesProvider,
  useWorkspaceInstanceList,
  useWorkspaceTabMark,
} from '../../../src/shell/workspace-instances-context.tsx';
import { WorkspaceInstances } from '../../../src/shell/workspace-instances.ts';
import { usePanelIntent } from '../../../src/shell/panel-intent.ts';
import { interact, mount } from '../../support/dom.ts';

function Panel() {
  const [items, setItems] = useState([
    { id: 'one', label: 'Shell one' },
    { id: 'two', label: 'Shell two' },
  ]);
  const [active, setActive] = useState('one');
  useWorkspaceInstanceList('terminals.terminals', items, {
    select: setActive,
    close: id => setItems(current => current.filter(item => item.id !== id)),
  });
  return <span data-selected={active} />;
}
describe('workspace instance adapters', () => {
  it('retains tabs while a remounted panel reads, then reconciles and restores its selection', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    const panel = 'terminals.terminals';
    const selected: string[] = [];
    subject.open({ key: `${panel}:one`, panel, label: 'Shell one' });
    subject.open({ key: `${panel}:gone`, panel, label: 'Gone' });
    subject.select(`${panel}:one`);
    function Reading({ ready }: { readonly ready: boolean }) {
      useWorkspaceInstanceList(
        panel,
        ready ? [{ id: 'one', label: 'Shell one' }] : [],
        {
          select: id => {
            selected.push(id);
          },
          close: () => {},
        },
        ready,
      );
      return null;
    }
    const view = await mount(
      <WorkspaceInstancesProvider store={subject}>
        <Reading ready={false} />
      </WorkspaceInstancesProvider>,
    );
    try {
      expect(subject.list()).toHaveLength(2);
      // Act
      await view.render(
        <WorkspaceInstancesProvider store={subject}>
          <Reading ready />
        </WorkspaceInstancesProvider>,
      );
      // Assert
      expect(subject.list().map(tab => tab.key)).toEqual([`${panel}:one`]);
      expect(selected).toEqual(['one']);
    } finally {
      await view.unmount();
    }
  });
  it('handles an initial + request once across panel remounts', async () => {
    // Arrange
    const subject = new WorkspaceInstances();
    let calls = 0;
    const intent = { id: subject.nextRequest(), action: 'new-terminal' };
    function Requested() {
      usePanelIntent(intent, 'new-terminal', () => {
        calls += 1;
      });
      return null;
    }
    // Act
    const first = await mount(
      <WorkspaceInstancesProvider store={subject}>
        <Requested />
      </WorkspaceInstancesProvider>,
    );
    await first.unmount();
    const second = await mount(
      <WorkspaceInstancesProvider store={subject}>
        <Requested />
      </WorkspaceInstancesProvider>,
    );
    try {
      expect(calls).toBe(1);
    } finally {
      await second.unmount();
    }
  });
  it('publishes lists and routes selection/close to only the owning ferret', async () => {
    // Arrange
    const first = new WorkspaceInstances();
    const second = new WorkspaceInstances();
    const view = await mount(
      <>
        <WorkspaceInstancesProvider store={first}>
          <Panel />
        </WorkspaceInstancesProvider>
        <WorkspaceInstancesProvider store={second}>
          <Panel />
        </WorkspaceInstancesProvider>
      </>,
    );
    try {
      expect(first.list().map(item => item.label)).toEqual(['Shell one', 'Shell two']);
      // Act
      await interact(() => first.select('terminals.terminals:two'));
      await interact(async () => {
        await first.close('terminals.terminals:one');
      });
      // Assert
      expect(view.container.querySelector('[data-selected]')?.getAttribute('data-selected')).toBe('two');
      expect(first.list().map(item => item.key)).toEqual(['terminals.terminals:two']);
      expect(second.list()).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it('a mark from outside opens the tab without going to it, goes by itself, and leaves the tab', async () => {
    const subject = new WorkspaceInstances();
    subject.open({ key: 'terminals.console', panel: 'terminals.console', label: 'Console' });
    subject.select('terminals.console');
    const Marked = ({ status }: { readonly status: 'error' | undefined }) => {
      useWorkspaceTabMark('asks.rules', 'Rules', status);
      return null;
    };
    const at = (status: 'error' | undefined) => (
      <WorkspaceInstancesProvider store={subject}>
        <Marked status={status} />
      </WorkspaceInstancesProvider>
    );
    const view = await mount(at(undefined));
    try {
      expect(subject.list().map(tab => tab.key)).toEqual(['terminals.console']);
      await view.render(at('error'));
      expect(subject.list()[1]).toEqual({ key: 'asks.rules', panel: 'asks.rules', label: 'Rules', status: 'error' });
      expect(subject.active()).toBe('terminals.console');
      await view.render(at(undefined));
      expect(subject.list()[1]).toEqual({ key: 'asks.rules', panel: 'asks.rules', label: 'Rules' });
    } finally {
      await view.unmount();
    }
  });
});
