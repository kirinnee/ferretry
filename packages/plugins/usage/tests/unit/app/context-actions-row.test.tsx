import { describe, expect, it } from 'bun:test';
import { FerretWorkspaceActionsProvider } from '@ferretry/app';
import { mount } from '@ferretry/app/testing';
import type { ActionsRowOffer } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ContextActionsRow, CONTEXT_PANEL_ID } from '../../../app/features/context/context-actions-row.tsx';

const slot = (offered: (ActionsRowOffer | null)[]): PanelProps =>
  ({
    ferret: 'f1',
    name: 'mara',
    canControl: true,
    offer: (_id: string, row: ActionsRowOffer | null) => {
      offered.push(row);
    },
  }) as unknown as PanelProps;

const inWorkspace = (ferret: string, shows: boolean, shown: string[], offered: (ActionsRowOffer | null)[]) => (
  <FerretWorkspaceActionsProvider
    daemon="d"
    ferret={ferret}
    canControl
    showPanel={id => shown.push(id)}
    shows={() => shows}
  >
    <ContextActionsRow {...slot(offered)} />
  </FerretWorkspaceActionsProvider>
);

describe('usage#0 Open Context row (ferrets.actions-row)', () => {
  it('offers "Open Context", which brings the ferret’s Context on screen, and withdraws on unmount', async () => {
    const offered: (ActionsRowOffer | null)[] = [];
    const shown: string[] = [];
    const view = await mount(inWorkspace('f1', true, shown, offered));
    const row = offered[0];
    expect(row).toMatchObject({ id: 'open-context', label: 'Open Context', group: 'ferret' });
    await row?.run();
    expect(shown).toEqual([CONTEXT_PANEL_ID]);
    view.unmount();
    expect(offered.at(-1)).toBeNull();
  });
  it('offers nothing where the layout does not place the panel or the workspace is another ferret’s', async () => {
    for (const [ferret, shows] of [
      ['f1', false],
      ['f2', true],
    ] as const) {
      const offered: (ActionsRowOffer | null)[] = [];
      const view = await mount(inWorkspace(ferret, shows, [], offered));
      expect(offered).toEqual([null]);
      view.unmount();
    }
  });
  it('offers nothing outside a workspace or without the slot’s props', async () => {
    const offered: (ActionsRowOffer | null)[] = [];
    const view = await mount(<ContextActionsRow {...slot(offered)} />);
    expect(offered).toEqual([null]);
    view.unmount();
    const bare = await mount(<ContextActionsRow />);
    bare.unmount();
  });
});
