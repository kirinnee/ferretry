import { describe, it } from 'bun:test';
import should from 'should';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { type FerretBrowserGuard, pageRoutes } from '../../../daemon/pages/routes.ts';
import { protectionWindows } from '../../../daemon/protection/windows.ts';
import { driveSignIn, DRIVE_WORDS } from '../../../daemon/tools/sign-in-drive.ts';
import { TabActs } from '../../../daemon/tools/sign-in-doors.ts';
import { withCountedActs } from '../../../daemon/tools/counted-act.ts';
import { callOf, type CallerKind } from '../../support/call.ts';
import { browserKernel } from '../../support/kernel.ts';
import { driveWorld, snapshot } from '../../support/sign-in-run.ts';

/**
 * A PERSON LOOKING AT THE TAB IS NOT AN ACT ON IT. The app sends `resize` (it sizes the picture) and `activate-page` (it follows
 * the page) only to show what is there; both are the op `navigate`, which the counted gate lists as "the owner acted", and a
 * sign-in run that sees the owner act ends "the owner took the tab over". Through the real route, over the real gate and list:
 * a person's look leaves the list empty, everything else a person does is one act of the owner, and a ferret's own is `other`.
 */
const OWNS_EVERY_PAGE: FerretBrowserGuard = {
  check: async () => undefined,
  owned: async (_ferret, _target, pages) => new Set(pages.map(each => each.id)),
};
const NOW = Date.parse('2026-12-27T10:00:00.000Z');

function rig(actor: 'owner-viewer' | 'ferret') {
  const kernel = browserKernel({ actor }).kernel as unknown as KernelPorts;
  const acts = new TabActs();
  const counted = withCountedActs(kernel, acts);
  const status = {
    state: 'running',
    activePageId: 'p1',
    url: 'https://login.example.com/',
    pages: [{ id: 'p1', url: 'https://login.example.com/', title: 'Sign in' }],
  };
  const browser = {
    status: async () => status,
    act: async () => ({ status }),
  };
  const protection = protectionWindows({
    now: () => NOW,
    connections: () =>
      ({
        advertisement: () => ({
          advertisement: { kind: 'none', refusal: {} },
          appOrigin: 'https://ferretry.example.test',
          allowedOrigins: ['https://ferretry.example.test'],
        }),
      }) as never,
    windows: [() => new LiveWindowLedger(() => NOW)],
  });
  const routes = pageRoutes(counted, {} as never, browser as never, OWNS_EVERY_PAGE, protection);
  const act = async (body: Record<string, unknown>, kind: CallerKind): Promise<void> => {
    const { call } = callOf({ method: 'POST', path: '/v1/ferrets/s1/browser', body, kind });
    (call as { params: unknown }).params = new Map([['ferretId', 's1']]);
    await routes['POST /v1/ferrets/:ferretId/browser'](call);
  };
  const since = acts.since('s1', 'p1');
  const mark = since(Number.POSITIVE_INFINITY).newest;
  return { act, acts, list: () => since(mark).list };
}

describe("a person's look at the tab, through the real route", () => {
  it('should leave the list empty for the owner-viewer resize and activate-page', async () => {
    const world = rig('owner-viewer');
    await world.act({ action: 'resize', pageId: 'p1', width: 390, height: 700 }, 'host');
    await world.act({ action: 'activate-page', pageId: 'p1' }, 'host');
    should(world.list()).eql([]);
  });

  it('should list every other thing the same person does as one act of the owner', async () => {
    for (const body of [
      { action: 'reload', pageId: 'p1' },
      { action: 'back', pageId: 'p1' },
      { action: 'forward', pageId: 'p1' },
      { action: 'navigate', pageId: 'p1', url: 'https://login.example.com/other' },
    ]) {
      const world = rig('owner-viewer');
      await world.act(body, 'host');
      should({ action: body.action, list: world.list() }).eql({ action: body.action, list: [{ by: 'owner' }] });
    }
  });

  it("should list a ferret's own resize as a ferret act of no known kind", async () => {
    const world = rig('ferret');
    await world.act({ action: 'resize', pageId: 'p1', width: 390, height: 700 }, 'agent');
    should(world.list()).eql([{ by: 'ferret', what: 'other' }]);
  });

  it('should keep a run going when the owner only looks: a wrong password is asked again, not unclear', async () => {
    const owner = rig('owner-viewer');
    const world = driveWorld(
      [snapshot('password', { doc: 'a', path: '/step' }), snapshot('password', { doc: 'b', path: '/step' })],
      { acts: owner.acts.since('s1', 'p1') },
    );
    const typed = world.run.step.bind(world.run);
    world.run.step = async at => {
      const said = await typed(at);
      // The value is in; the owner opens the tab in the app, which sizes its picture and follows the page.
      await owner.act({ action: 'resize', pageId: 'p1', width: 390, height: 700 }, 'host');
      await owner.act({ action: 'activate-page', pageId: 'p1' }, 'host');
      return said;
    };
    world.run.onStep = (_at, count) => {
      if (count >= 2) return 'over';
      world.tab.at += 1;
      return 'typed';
    };
    await driveSignIn(world.ports);
    // The step came back on the next page and was asked again; the run was not ended as unclear.
    should(world.run.steps).have.length(2);
    should(world.run.ended).eql([]);
    should(world.run.result).not.equal('unclear');
    should(JSON.stringify(world.run.ended)).not.containEql(DRIVE_WORDS.ownerTook);
  });
});
