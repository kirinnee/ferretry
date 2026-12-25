import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { stepHarness } from '../../../contract/testing/index.ts';
import { AppearancePage } from '../../../app/features/setup-flow/appearance-page.tsx';
import { NamePage, routeNameDecision } from '../../../app/features/setup-flow/shell-pages.tsx';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

describe('Onboarding’s own two pages', () => {
  it('the name step: asking shows the page, an already-named machine skips it, an answer is done and moves on', () => {
    const asking = stepHarness();
    routeNameDecision(asking.host, 'asking');
    expect(asking.calls).toEqual([{ kind: 'ready' }]);

    const named = stepHarness();
    routeNameDecision(named.host, 'named');
    expect(named.decision).toBe('skipped');
    expect(named.skippedWhy).toBe('already-set');

    const settled = stepHarness();
    routeNameDecision(settled.host, 'settled');
    expect(settled.calls).toEqual([{ kind: 'done' }, { kind: 'next' }]);
  });

  it('a machine that cannot say whether it has a name is never called found: the save says so, and the step stays open', async () => {
    const runtime = {
      subscribe: () => () => undefined,
      version: () => 0,
      client: () => ({ call: () => Promise.reject(new Error('offline')) }),
      daemons: { get: () => ({ daemon: 'a' }), chosenName: () => undefined, nameSettled: () => undefined },
    };
    const harness = stepHarness();
    view = await mount(
      <ShellContext.Provider value={{ runtime } as never}>
        <NamePage daemon="a" step={harness.host} />
      </ShellContext.Provider>,
    );
    await interact(() => new Promise<void>(resolve => setImmediate(resolve)));
    expect(harness.decision).toBe('shown');
    expect(harness.calls.some(call => call.kind === 'skip')).toBe(false);
    await expect(harness.runCommit()).rejects.toThrow('did not say whether it has a name');
  });

  it('the appearance page is ready at once (it has nothing to look up)', async () => {
    const harness = stepHarness({ phase: 'client' });
    view = await mount(<AppearancePage step={harness.host} />);
    expect(harness.decision).toBe('shown');
  });
});
