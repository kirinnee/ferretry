import { describe, it } from 'bun:test';
import should from 'should';
import type { SurfaceOpener } from '../../../contract/wire/surface.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * THE INVARIANT, path by path: a browser a person ever used, holds or may be using is never closed by Ferretry; only a browser
 * nobody but ferrets used is reclaimed (J-0130). Every automatic path is run against every protection, so a path that stops
 * asking the gate fails here, and `close-gate-paths.test.ts` fails when a path is added that this list does not have.
 */
const MINE: SurfaceOpener = { by: 'agent', sessionId: 's1' };
const OPEN = { openedBy: MINE } as const;

function world() {
  const tabs = new Tabs();
  const timers: { action: () => void; cancelled: boolean }[] = [];
  const held = new Set<string>();
  const ended = new Set<string>();
  const service = new BrowserSessionService(
    { get: async id => (ended.has(id) ? { ended: true } : {}) },
    { launch: async () => tabs.automation },
    () => 0,
    {
      timeoutMs: 900_000,
      after: (_milliseconds, action) => {
        const timer = { action, cancelled: false };
        timers.push(timer);
        return {
          cancel: () => {
            timer.cancelled = true;
          },
        };
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    async (_owner, page) => held.has(page),
  );
  return {
    tabs,
    service,
    held,
    ended,
    /** The idle clock runs out, if one is running. */
    idle: async (): Promise<void> => {
      const timer = timers.filter(each => !each.cancelled).at(-1);
      if (timer === undefined) return;
      timer.cancelled = true;
      timer.action();
      await settled();
    },
    closed: () => tabs.calls.includes('close'),
  };
}
type World = ReturnType<typeof world>;

/** The gate's continuations, with no clock. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
}

/** Every way Ferretry itself may end a browser. Each begins with one page, `app`, that the ferret s1 opened. */
const PATHS: Readonly<Record<string, (made: World, app: string) => Promise<unknown>>> = {
  'the ferret ends': async ({ service }) => await service.endSession('s1'),
  'the idle clock runs out': async ({ idle }) => await idle(),
  'a ferret closes the last page with its tool': async ({ service }, app) => await service.closePage('s1', app),
  'a ferret closes the last page over the toolbar route': async ({ service }, app) =>
    await service.act('s1', { action: 'close-page', pageId: app }, OPEN),
  'the last page closes inside Chrome': async ({ tabs }, app) => {
    tabs.chromeClose(app);
    await settled();
  },
  'the worker that drives it dies': async ({ tabs }) => {
    tabs.loseWorker();
    await settled();
  },
  'the worker that drives it dies and no other starts': async ({ tabs, service }) => {
    // With nobody to ask Chrome, the last list is what there is to go by: a page must have been on it.
    await service.status('s1');
    tabs.reattachFailure = new Error('no worker');
    tabs.loseWorker();
    await settled();
  },
  'the session’s pages are released': async ({ service }) => await service.releaseSession('s1'),
  'a ferret stops its browser': async ({ service }) => await service.act('s1', { action: 'stop' }, OPEN),
  'an open fails after the last page went': async ({ service, tabs }, app) => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    Object.assign(tabs.automation, {
      newPage: async () => {
        entered.resolve();
        await gate.promise;
        throw new Error('the window failed');
      },
    });
    const opening = service.openPage('s2', 'late').catch(() => undefined);
    await entered.promise;
    await service.closePage('s1', app);
    gate.resolve();
    await opening;
  },
  'a toolbar open fails after the last page went': async ({ service, tabs }, app) => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    Object.assign(tabs.automation, {
      newPage: async () => {
        entered.resolve();
        await gate.promise;
        throw new Error('the window failed');
      },
    });
    const opening = service.act('s2', { action: 'new-page' }, OPEN).catch(() => undefined);
    await entered.promise;
    await service.closePage('s1', app);
    gate.resolve();
    await opening;
  },
};

/** Everything that protects a browser whatever becomes of the ferret's own page. */
const PROTECTIONS: Readonly<Record<string, (made: World, app: string) => Promise<void> | void>> = {
  'a person used it': ({ service }, app) => service.personActedOn('s1', app),
  'a person used its toolbar': async ({ service }) =>
    void (await service.act('s1', { action: 'reload' }, { person: true })),
  'a person sent it input and left': async ({ service }) => {
    const screen = await service.attachViewer(
      's1',
      () => undefined,
      () => undefined,
      'admin',
    );
    await service.dispatchHumanInput('s1', { kind: 'key', type: 'keyDown', key: 'a' } as never, {
      id: screen.viewerId,
      caller: 'admin',
    });
    screen.detach();
  },
  'it shows a page no ferret owns': ({ tabs }) =>
    void tabs.pages.push({ id: 'stray', url: 'https://stray.test/', title: '' }),
  'Chrome’s startup page was sent somewhere': ({ tabs }) => {
    tabs.pages = tabs.pages.map(page => (page.id === 'p0' ? { ...page, url: 'https://typed.test/' } : page));
  },
  'its window is on a person’s desktop': ({ tabs }) => void Object.assign(tabs.automation, { onDesktop: true }),
};

describe('the close gate: every automatic path against every protection', () => {
  for (const [path, run] of Object.entries(PATHS)) {
    it(`closes a browser only ferrets used (J-0130) when ${path}`, async () => {
      const made = world();
      const app = await made.service.openPage('s1', 'app', OPEN);

      await run(made, app.id);

      should(made.tabs.calls.filter(call => call === 'close')).have.length(1);
      should(made.service.overview()).match({ state: 'stopped' });
    });

    for (const [why, protect] of Object.entries(PROTECTIONS))
      it(`keeps the browser when ${path} and ${why}`, async () => {
        const made = world();
        const app = await made.service.openPage('s1', 'app', OPEN);
        await protect(made, app.id);

        await run(made, app.id);
        // Whatever the path left behind, no later end or idle deadline closes it either.
        await made.service.endSession('s1');
        await made.idle();
        await made.idle();

        should(made.closed()).be.false();
        should(made.service.overview()).match({ state: 'running' });
      });
  }

  for (const path of ['the ferret ends', 'the idle clock runs out'])
    it(`keeps the browser when ${path} while a person holds a page, and for good once the hold was seen`, async () => {
      const made = world();
      const app = await made.service.openPage('s1', 'app', OPEN);
      made.held.add(app.id);
      await PATHS[path]?.(made, app.id);
      should(made.closed()).be.false();

      // Handed back without a word to the daemon but the journal's.
      made.held.clear();
      await made.service.endSession('s1');
      await made.idle();
      await made.service.closePage('s1', app.id);

      should(made.closed()).be.false();
    });

  it('keeps a browser whose pages cannot be listed, and asks again at the next deadline', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', OPEN);
    const { location } = made.tabs.automation;
    made.tabs.automation.location = async () => {
      throw new Error('no list');
    };
    await made.service.endSession('s1');
    await made.idle();
    should(made.closed()).be.false();

    made.tabs.automation.location = location;
    await made.idle();
    should(made.closed()).be.true();
  });

  it('starts the idle clock again on a page nobody owns, and reclaims the browser once it has gone', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', OPEN);
    made.tabs.pages.push({ id: 'stray', url: 'https://stray.test/', title: '' });
    await made.idle();
    should(made.closed()).be.false();

    made.tabs.chromeClose('stray');
    await settled();
    should(made.closed()).be.false();
    await made.idle();

    should(made.closed()).be.true();
  });

  it('judges a popup Chrome lists only at the last look', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', OPEN);
    const { location } = made.tabs.automation;
    made.tabs.automation.location = async page => {
      made.tabs.automation.location = location;
      made.tabs.pages.push({ id: 'stray', url: 'https://stray.test/', title: '' });
      return await location(page);
    };

    await made.service.endSession('s1');

    should(made.closed()).be.false();
  });

  describe('a replacement worker withholds capture of every tab (J-0130)', () => {
    const WITHHELD = '[capture withheld]';
    const withhold = (made: World, only?: string): void => {
      made.tabs.pages = made.tabs.pages.map(page =>
        only === undefined || page.id === only ? { ...page, url: 'about:blank', title: WITHHELD } : page,
      );
    };

    it('still reclaims the browser when the only other tab is Chrome’s own startup tab, confirmed blank at launch', async () => {
      for (const path of ['the ferret ends', 'the idle clock runs out']) {
        const made = world();
        const app = await made.service.openPage('s1', 'app', OPEN);
        withhold(made);
        await made.service.status('s1');

        await PATHS[path]?.(made, app.id);

        should(made.closed()).be.true();
      }
    });

    it('keeps the browser for a withheld tab the daemon never confirmed (a tab an open lost its reply for)', async () => {
      const made = world();
      await made.service.openPage('s1', 'app', OPEN);
      made.tabs.pages.push({ id: 'stray', url: 'https://stray.test/', title: '' });
      withhold(made);
      await made.service.status('s1');

      await made.service.endSession('s1');
      await made.idle();

      should(made.closed()).be.false();
    });

    it('keeps the browser when a readable list showed the startup tab somewhere else before it was withheld', async () => {
      const made = world();
      await made.service.openPage('s1', 'app', OPEN);
      made.tabs.pages = made.tabs.pages.map(page =>
        page.id === 'p0' ? { ...page, url: 'https://typed.test/' } : page,
      );
      await made.service.status('s1');
      withhold(made);
      await made.service.status('s1');

      await made.service.endSession('s1');
      await made.idle();

      should(made.closed()).be.false();
    });
  });

  it('does not take the machine’s own `local` sign-in page for a person: the browser is reclaimed as before', async () => {
    for (const path of ['the ferret ends', 'the idle clock runs out']) {
      const made = world();
      const app = await made.service.openPage('s1', 'app', OPEN);
      const helper = await made.service.openPage('s1', 'machine-sign-in', { openedBy: { by: 'local' } });
      await made.service.closePage('s1', helper.id);
      should(made.closed()).be.false();

      await PATHS[path]?.(made, app.id);

      should(made.closed()).be.true();
    }
  });
});

describe('the close gate: the final check and the flip are one step', () => {
  // A person's mark lands at every point of each path in turn: by then Chrome's close was asked for, or it never is.
  for (const [path, run] of Object.entries(PATHS))
    it(`never closes after a mark that came first, wherever it lands while ${path}`, async () => {
      let kept = 0;
      let closed = 0;
      for (let turns = 0; turns < 80; turns += 1) {
        const made = world();
        const app = await made.service.openPage('s1', 'app', OPEN);
        const running = run(made, app.id);
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        const before = made.closed();
        made.service.personActedOn('s1', app.id);
        await running;
        await settled();

        should(made.closed()).equal(before);
        if (before) closed += 1;
        else kept += 1;
      }
      // Both sides of the flip were really visited.
      should(kept).be.above(0);
      should(closed).be.above(0);
    });

  it('refuses a person’s input and act once closed, and gives the next open a fresh browser', async () => {
    const made = world();
    const app = await made.service.openPage('s1', 'app', OPEN);
    const reply = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const close = made.tabs.automation.close;
    made.tabs.automation.close = async () => {
      asked.resolve();
      await reply.promise;
      await close();
    };
    const ending = made.service.endSession('s1');
    await asked.promise;

    const refusal = async (work: Promise<unknown>): Promise<unknown> =>
      await work.then(
        () => undefined,
        (error: unknown) => error,
      );
    should(
      await refusal(
        made.service.dispatchHumanInput('s1', { kind: 'key', type: 'keyDown', key: 'a' } as never, {
          id: 'x',
          caller: 'admin',
        }),
      ),
    ).match({ code: 'not_running' });
    should(await refusal(made.service.act('s1', { action: 'reload' }, { person: true }))).match({
      code: 'not_running',
    });
    made.service.personActedOn('s1', app.id);
    should(made.tabs.inputs).deepEqual([]);
    const opening = made.service.openPage('s2', 'docs', { person: true });
    reply.resolve();
    await ending;

    should((await opening).name).equal('docs');
    should(made.tabs.calls.filter(call => call === 'close')).have.length(1);
    should(made.service.overview()).match({ state: 'running' });
  });
});

describe('the close gate: what a person asks for', () => {
  it('lets a person stop the browser they used, on their own desktop too, once nothing is left in it', async () => {
    for (const onDesktop of [false, true]) {
      const made = world();
      Object.assign(made.tabs.automation, { onDesktop });
      const app = await made.service.openPage('s1', 'app', OPEN);
      made.service.personActedOn('s1', app.id);

      await made.service.act('s1', { action: 'stop' }, { person: true });

      should(made.closed()).be.true();
    }
  });

  it('lets a person stop a browser whose last tab they had already closed', async () => {
    const made = world();
    const app = await made.service.openPage('s1', 'app', OPEN);
    await made.service.act('s1', { action: 'close-page', pageId: app.id }, { person: true });
    should(made.closed()).be.false();

    await made.service.act('s1', { action: 'stop' }, { person: true });

    should(made.closed()).be.true();
  });

  it('keeps what else is open in it on a person’s stop, and a browser that ferret never used', async () => {
    const shared = world();
    await shared.service.openPage('s1', 'app', OPEN);
    shared.tabs.pages.push({ id: 'stray', url: 'https://stray.test/', title: '' });
    await shared.service.act('s1', { action: 'stop' }, { person: true });
    should(shared.closed()).be.false();

    const other = world();
    const docs = await other.service.openPage('s2', 'docs', { person: true });
    await other.service.closePage('s2', docs.id);
    await other.service.act('s1', { action: 'stop' }, { person: true });
    should(other.closed()).be.false();
  });

  it('does not count a person’s stop as using the browser: another ferret’s is still reclaimed', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', OPEN);
    await made.service.openPage('s2', 'docs', { openedBy: { by: 'agent', sessionId: 's2' } });
    await made.service.act('s1', { action: 'stop' }, { person: true });
    should(made.closed()).be.false();

    await made.service.endSession('s2');

    should(made.closed()).be.true();
  });

  it('closes whatever runs when the whole browser is ordered closed, a launch under way included', async () => {
    const made = world();
    const app = await made.service.openPage('s1', 'app', OPEN);
    made.service.personActedOn('s1', app.id);
    await Promise.all([made.service.closeAll(), made.service.closeAll()]);
    should(made.tabs.calls.filter(call => call === 'close')).have.length(1);

    const opening = made.service.openPage('s1', 'again', OPEN).catch(() => undefined);
    while (made.service.overview().state !== 'starting') await Promise.resolve();
    await made.service.closeAll();
    await opening;
    should(made.service.overview()).match({ state: 'stopped' });
  });
});
