/** A request from outside the workspace (the header's Options › Info) reaches only the workspace of the ferret it names. */
import { describe, expect, test } from 'bun:test';
import { requestSidePanel, useSidePanelRequests } from '../../../src/shell/side-panel-request.ts';
import { ensureDom, render, run } from '../../../src/testing/index.ts';

ensureDom();

function Listener({ daemon, ferret, seen }: { daemon: string; ferret: string; seen: string[] }) {
  useSidePanelRequests(daemon, ferret, id => seen.push(`${daemon}/${ferret}:${id}`));
  return null;
}

describe('requestSidePanel', () => {
  test('shows the panel in the workspace of that ferret on that daemon only', () => {
    const seen: string[] = [];
    const page = render(
      <>
        <Listener daemon="ws" ferret="zoe" seen={seen} />
        <Listener daemon="ws" ferret="kit" seen={seen} />
        <Listener daemon="other" ferret="zoe" seen={seen} />
      </>,
    );
    run(() => requestSidePanel({ daemon: 'ws', ferret: 'zoe', panelId: 'ferret-info' }));
    expect(seen).toEqual(['ws/zoe:ferret-info']);
    run(() => requestSidePanel({ ferret: 'kit', panelId: 'ferret-info' }));
    expect(seen).toEqual(['ws/zoe:ferret-info', 'ws/kit:ferret-info']);
    run(() => page.unmount());
  });

  test('is dropped when nobody listens, and not remembered for a workspace that mounts later', () => {
    requestSidePanel({ ferret: 'zoe', panelId: 'ferret-info' });
    const seen: string[] = [];
    const page = render(<Listener daemon="ws" ferret="zoe" seen={seen} />);
    expect(seen).toEqual([]);
    run(() => page.unmount());
  });
});
