import { describe, expect, it } from 'bun:test';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { OldKeyFerrets } from '../../../app/features/old-key-ferrets.tsx';
import type { LoginsClient } from '../../../app/lib/client.ts';
import { login } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, type Route, scripted } from './support/client.ts';

// A running ferret keeps the key it was started with. The login's page names those ferrets and offers the one cure.

const STATUS = 'GET /v1/restarts';
const LIST = 'GET /v1/ferrets';
const RESTART = 'POST /v1/restarts';
const AT = '2026-12-20T10:00:00.000Z';
const key = { kind: 'login', words: 'the key of studio changed' };
const outdated = (id: string, reason: object = key) => ({ id, name: id, reasons: [reason] });
const queued = (id: string) => ({ id, name: id, since: AT, reason: 'mid-turn', onlyIfOutdated: false });
const ferret = (id: string, name: string, on: string) => ({
  id,
  name,
  login: on,
  state: 'working',
});
const roster = [ferret('f1', 'lea', 'studio'), ferret('f2', 'bo', 'studio'), ferret('f3', 'sam', 'other')];
const result = (over: object = {}) => ({ restarted: [], queued: [], skipped: [], failed: [], ...over });

const shown = async (
  routes: Record<string, Route>,
  calls: Call[] = [],
  client = scripted(routes, calls),
  lookAgainMs?: number,
) => {
  const view = await mount(
    <OldKeyFerrets
      login={login({ id: 'studio' })}
      client={client}
      {...(lookAgainMs === undefined ? {} : { lookAgainMs })}
    />,
  );
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  const line = () => view.container.querySelector('[data-login-old-key]')?.textContent ?? null;
  const button = () => view.container.querySelector<HTMLButtonElement>('[data-login-old-key-restart]');
  const press = async () => {
    await interact(() => must(button(), 'Restart CLI').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  };
  const said = () => view.container.querySelector('[data-login-old-key-said]')?.textContent ?? null;
  return { view, line, button, press, said };
};

describe('the ferrets that still hold a login’s old key', () => {
  it('names the ones on this login and no other, and restarts just those', async () => {
    const calls: Call[] = [];
    let status: object = { outdated: [outdated('f1'), outdated('f2'), outdated('f3')], queued: [] };
    const page = await shown(
      {
        [STATUS]: () => status,
        [LIST]: roster,
        [RESTART]: () => {
          status = { outdated: [outdated('f2')], queued: [queued('f2')] };
          return result({ restarted: [{ id: 'f1' }], queued: [{ id: 'f2', reason: 'mid-turn' }] });
        },
      },
      calls,
    );
    expect(page.line()).toStartWith('2 running ferrets still use the old key: lea, bo.');

    await page.press();

    expect(calls.find(call => call.route === RESTART)?.body).toEqual({ scope: 'ids', ids: ['f1', 'f2'] });
    expect(page.said()).toBe('1 ferret restarted. 1 ferret will restart when idle.');
    // One is waiting already: it is said, and there is nothing more to press.
    expect(page.line()).toBe('1 running ferret still uses the old key: bo (restarts when idle).');
    expect(page.button()).toBeNull();
    await page.view.unmount();
  });

  describe('on a page that stays open', () => {
    /** A page whose machine can be heard: `changed` says a ferret changed, `listening` how many hear it. */
    const open = async (routes: Record<string, Route>, calls: Call[] = []) => {
      const heard = new Set<(change: { ferret: string }) => void>();
      const client = {
        ...scripted(routes, calls),
        subscribe: (event: unknown, listener: (change: never) => void) => {
          expect(event).toBe(FerretsChanged);
          const hear = listener as (change: { ferret: string }) => void;
          heard.add(hear);
          return () => void heard.delete(hear);
        },
      } as LoginsClient;
      const page = await shown(routes, calls, client);
      const changed = async (id: string) => {
        await interact(() => {
          for (const hear of [...heard]) hear({ ferret: id });
        });
        await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
      };
      return { ...page, changed, listening: () => heard.size };
    };

    it('the line, and the promise of a restart, go when the waiting ferret has restarted', async () => {
      let status: object = { outdated: [outdated('f1')], queued: [] };
      const page = await open({
        [STATUS]: () => status,
        [LIST]: roster,
        [RESTART]: () => {
          status = { outdated: [outdated('f1')], queued: [queued('f1')] };
          return result({ queued: [{ id: 'f1', reason: 'mid-turn' }] });
        },
      });
      await page.press();
      expect(page.line()).toBe('1 running ferret still uses the old key: lea (restarts when idle).');
      expect(page.said()).toBe('1 ferret will restart when idle.');

      // Still waiting: a change that is not the restart takes nothing away.
      await page.changed('f1');
      expect(page.line()).toContain('lea (restarts when idle)');
      expect(page.said()).toBe('1 ferret will restart when idle.');

      status = { outdated: [], queued: [] };
      await page.changed('f1');
      expect(page.line()).toBeNull();
      expect(page.said()).toBeNull();
      // Nobody is left to wait for, so nothing is listened to.
      expect(page.listening()).toBe(0);
      await page.view.unmount();
    });

    it('asks again only for the ferrets it names, and stops when the page closes', async () => {
      const calls: Call[] = [];
      const page = await open({ [STATUS]: { outdated: [outdated('f1')], queued: [] }, [LIST]: roster }, calls);
      const before = calls.length;
      await page.changed('f2');
      expect(calls.length).toBe(before);
      await page.changed('f1');
      expect(calls.length).toBeGreaterThan(before);
      await page.view.unmount();
      expect(page.listening()).toBe(0);
    });

    it('says still what failed when the waiting one has restarted', async () => {
      let status: object = { outdated: [outdated('f1'), outdated('f2')], queued: [] };
      const page = await open({
        [STATUS]: () => status,
        [LIST]: roster,
        [RESTART]: () => {
          status = { outdated: [outdated('f1'), outdated('f2')], queued: [queued('f1')] };
          return result({ queued: [{ id: 'f1', reason: 'mid-turn' }], failed: [{ id: 'f2', reason: 'no' }] });
        },
      });
      await page.press();
      expect(page.said()).toBe('1 ferret will restart when idle. 1 ferret could not restart.');
      status = { outdated: [outdated('f2')], queued: [] };
      await page.changed('f1');
      expect(page.line()).toStartWith('1 running ferret still uses the old key: bo.');
      expect(page.said()).toBe('1 ferret could not restart.');
      await page.view.unmount();
    });

    it('looks again by itself when no change is heard', async () => {
      let status: object = { outdated: [outdated('f1')], queued: [queued('f1')] };
      const page = await shown({ [STATUS]: () => status, [LIST]: roster }, [], undefined, 5);
      expect(page.line()).toContain('lea (restarts when idle)');
      // The restart was given up: the ferret is still on the old key, and the button is back.
      status = { outdated: [outdated('f1')], queued: [] };
      for (let turn = 0; turn < 200 && page.button() === null; turn += 1)
        await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
      expect(page.button()).not.toBeNull();
      status = { outdated: [], queued: [] };
      for (let turn = 0; turn < 200 && page.line() !== null; turn += 1)
        await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
      expect(page.line()).toBeNull();
      await page.view.unmount();
    });

    it('keeps the line when the machine cannot be asked again', async () => {
      let status: object = { outdated: [outdated('f1')], queued: [] };
      const page = await open({ [STATUS]: () => status, [LIST]: roster });
      status = new Error('gone');
      await page.changed('f1');
      expect(page.line()).toContain('lea');
      expect(page.listening()).toBe(1);
      await page.view.unmount();
    });
  });

  it('draws nothing, and asks for no list, when no ferret needs a restart because of a login', async () => {
    const calls: Call[] = [];
    const upgrade = { kind: 'harness', words: 'Claude Code was upgraded (1.0.0 → 1.0.1)' };
    const page = await shown({ [STATUS]: { outdated: [outdated('f1', upgrade)], queued: [] }, [LIST]: roster }, calls);
    expect(page.line()).toBeNull();
    expect(calls.map(call => call.route)).toEqual([STATUS]);
    await page.view.unmount();
  });

  it('draws nothing on a machine that cannot be asked', async () => {
    const page = await shown({});
    expect(page.line()).toBeNull();
    await page.view.unmount();
  });

  it('says why a restart did not happen, and offers it again', async () => {
    const routes = { [STATUS]: { outdated: [outdated('f1')], queued: [] }, [LIST]: roster };
    const failed = await shown({ ...routes, [RESTART]: result({ failed: [{ id: 'f1', reason: 'no' }] }) });
    await failed.press();
    expect(failed.said()).toBe('1 ferret could not restart.');
    expect(failed.button()?.disabled).toBe(false);
    await failed.view.unmount();

    const gone = await shown({ ...routes, [RESTART]: result({ skipped: [{ id: 'f1', reason: 'not-running' }] }) });
    await gone.press();
    expect(gone.said()).toBe('Nothing needed restarting.');
    await gone.view.unmount();

    const lost = await shown({ ...routes, [RESTART]: new Error('gone') });
    await lost.press();
    expect(lost.said()).not.toBeNull();
    expect(lost.button()?.disabled).toBe(false);
    await lost.view.unmount();
  });
});
