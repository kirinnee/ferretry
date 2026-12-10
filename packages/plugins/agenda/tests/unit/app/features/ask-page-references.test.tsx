/**
 * THE WORDS OF AN ASK THAT NAME A FILE (`@src/a.ts`): proved through Ferrets' listing for the ask's own ferret, opened by Ferrets'
 * `ferrets.file-open`, and Files brought on screen only when the workspace around the page is that ferret's.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspaceActionsProvider } from '@ferretry/app';
import { ensureDom, type Mounted, WithAppHooks } from '@ferretry/app/testing';
import { FERRETS_FILE_OPEN_HOOK } from '@ferretry/core-ferrets/contract';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const drawn = async (workspaceFerret: string) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { why: 'Read @src/a.ts first', from: 'ferret-1' });
  const table = tableOf(world);
  table.ferrets = [{ id: 'ferret-1', name: 'ms-98', folder: '/repo' }];
  table.files = ['a.ts'];
  const opened: string[] = [];
  const shown: string[] = [];
  mounted = await mountShell(
    <WithAppHooks
      provided={{
        [FERRETS_FILE_OPEN_HOOK]: {
          open: (ferret: string, path: string) => {
            opened.push(`${ferret}:${path}`);
            return true;
          },
        },
      }}
    >
      <FerretWorkspaceActionsProvider
        canControl
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        ferret={workspaceFerret}
        showPanel={panel => shown.push(panel)}
        shows={() => false}
      >
        <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />
      </FerretWorkspaceActionsProvider>
    </WithAppHooks>,
  );
  await spin(20);
  return { opened, shown, root: mounted.container };
};

describe('an @file in an ask’s words', () => {
  it('opens a proved file in Files and brings Files on screen when the workspace is that ferret’s', async () => {
    const { opened, shown, root } = await drawn('ferret-1');
    await click(root, '[data-ask-why] a');
    expect(opened).toEqual(['ferret-1:src/a.ts']);
    expect(shown).toEqual(['files']);
  });

  it('opens the file but leaves another ferret’s workspace alone', async () => {
    const { opened, shown, root } = await drawn('someone-else');
    await click(root, '[data-ask-why] a');
    expect(opened).toEqual(['ferret-1:src/a.ts']);
    expect(shown).toEqual([]);
  });
});
