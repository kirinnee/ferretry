import { describe, it } from 'bun:test';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * A worker dies and its Chrome does not (`daemon/pages/worker-loss.ts`). That the gate is asked, against every protection, is
 * `close-gate.test.ts`'s; here, what a browser that is kept still has, and what becomes of one no worker can be started for.
 */
function world() {
  const tabs = new Tabs();
  let now = 0;
  let idle: (() => void) | undefined;
  const forgotten: string[] = [];
  const told: string[] = [];
  let heldAnswer: () => Promise<boolean> = async () => false;
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    { launch: async () => tabs.automation },
    () => now,
    {
      timeoutMs: 900_000,
      after: (_milliseconds, action) => {
        idle = action;
        return {
          cancel: () => {
            if (idle === action) idle = undefined;
          },
        };
      },
    },
    { forget: (id: string) => void forgotten.push(id), cleared: () => undefined } as never,
    { closed: (_session, page) => void told.push(page) },
    undefined,
    undefined,
    async () => await heldAnswer(),
  );
  return {
    tabs,
    service,
    forgotten,
    told,
    hold: (answer: () => Promise<boolean>) => {
      heldAnswer = answer;
    },
    pass: (milliseconds: number) => {
      now += milliseconds;
    },
    idle: async () => {
      const action = idle;
      idle = undefined;
      action?.();
      await settled();
    },
    count: (call: string) => tabs.calls.filter(each => each === call).length,
  };
}

async function settled(): Promise<void> {
  for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
}

describe('a browser whose worker died', () => {
  it('keeps its pages, their names, owners and lifetimes, and a screen on it goes on', async () => {
    const made = world();
    const app = await made.service.openPage('s1', 'app', { url: 'https://app.test/', person: true });
    const lifetime = made.service.pageLifetime(app.id);
    const ends: number[] = [];
    let frames = 0;
    await made.service.attachViewer(
      's1',
      () => {
        frames += 1;
      },
      end => void ends.push(end.code),
      'admin',
    );

    made.tabs.loseWorker();
    await settled();

    should(made.count('reattach')).equal(1);
    should(made.count('close')).equal(0);
    should(made.service.owns('s1', 'app')).be.true();
    should(made.service.pageLifetime(app.id)).equal(lifetime);
    should(lifetime?.live).be.true();
    should(made.told).deepEqual([]);
    should(ends).deepEqual([]);
    made.tabs.emit(app.id);
    should(frames).equal(1);
    // Who a page signs in was watched by the dead worker: it is no longer known.
    should(made.forgotten).containEql('s1');
    await made.service.actOnPage('s1', 'app', { action: 'read' });
  });

  it('forgets a page that went while nobody looked: a throwaway context ends with its worker', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', { person: true });
    const gone = await made.service.openPage('s1', 'private', { incognito: true });
    made.tabs.pages = made.tabs.pages.filter(page => page.id !== gone.id);

    made.tabs.loseWorker();
    await settled();

    should(made.service.owns('s1', 'private')).be.false();
    should(made.told).deepEqual([gone.id]);
  });

  it('stays open undriven when no worker starts, ends its screens, says why, and tries again only after a pause', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', { person: true });
    const ends: number[] = [];
    await made.service.attachViewer(
      's1',
      () => undefined,
      end => void ends.push(end.code),
      'admin',
    );
    made.tabs.reattachFailure = new Error('no worker');
    made.tabs.loseWorker();
    await settled();

    should(ends).deepEqual([1011]);
    should(made.count('close')).equal(0);
    should(await made.service.status('s1')).match({ state: 'running', pages: [{ name: 'app' }] });
    const refused = await made.service.openPage('s1', 'docs').catch((error: unknown) => error as Error);
    should((refused as Error).message).match(/still open.*Settings › Browser/u);
    should(made.count('reattach')).equal(1);

    // Whoever needs it next has it driven again.
    made.tabs.reattachFailure = undefined;
    made.pass(30_000);
    should((await made.service.openPage('s1', 'docs')).name).equal('docs');
    should(made.count('reattach')).equal(2);
    should(made.service.owns('s1', 'app')).be.true();
  });

  it('is not started over in a loop when each new worker dies at once', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', { person: true });
    for (let death = 0; death < 5; death += 1) {
      made.tabs.loseWorker();
      await settled();
    }
    should(made.count('reattach')).equal(1);
    should(made.service.overview()).match({ state: 'running' });
  });

  it('ends its screens when the new worker dies too while it takes over, so none is left watching nothing', async () => {
    const made = world();
    await made.service.openPage('s1', 'app', { person: true });
    const ends: number[] = [];
    await made.service.attachViewer(
      's1',
      () => undefined,
      end => void ends.push(end.code),
      'admin',
    );
    const { location } = made.tabs.automation;
    made.tabs.automation.location = async page => {
      made.tabs.automation.location = location;
      made.tabs.loseWorker();
      return await location(page);
    };

    made.tabs.loseWorker();
    await settled();

    should(ends).deepEqual([1011]);
    should(made.count('reattach')).equal(1);
    should(made.service.overview()).match({ state: 'running' });
  });

  it('is reclaimed when a screen was all that kept it and no worker starts (J-0130)', async () => {
    const made = world();
    await made.service.openPage('s1', 'app');
    const ends: number[] = [];
    await made.service.attachViewer(
      's1',
      () => undefined,
      end => void ends.push(end.code),
      'admin',
    );
    made.tabs.reattachFailure = new Error('no worker');
    made.tabs.loseWorker();
    await settled();

    should(ends).deepEqual([1011]);
    should(made.count('close')).equal(1);
    should(made.service.overview()).match({ state: 'stopped' });
  });

  it('is kept only for now by a hold that could not be read, then reclaimed by the clock though nothing drives it', async () => {
    const made = world();
    await made.service.openPage('s1', 'app');
    made.hold(async () => {
      throw new Error('the journal is locked');
    });
    made.tabs.reattachFailure = new Error('no worker');
    made.tabs.loseWorker();
    await settled();
    should(made.count('close')).equal(0);

    made.hold(async () => false);
    await made.idle();

    should(made.count('close')).equal(1);
  });

  it('gives a tab whose open died half way to the ferret that asked, so the browser is reclaimed (J-0130)', async () => {
    const made = world();
    await made.service.openPage('s1', 'app');
    const arriving = Promise.withResolvers<never>();
    const left = Promise.withResolvers<void>();
    const { navigate } = made.tabs.automation;
    made.tabs.automation.navigate = async (page, url) => {
      await navigate(page, url);
      left.resolve();
      return await arriving.promise;
    };
    const opening = made.service.openPage('s2', 'slow', { url: 'https://slow.test/' }).catch((error: unknown) => error);
    await left.promise;

    // Whose it is was written down before it went anywhere.
    const slow = made.tabs.pages.at(-1)?.id ?? '';
    should(made.service.ownsId('s2', slow)).be.true();
    // The tab cannot be closed by a worker that is dead.
    made.tabs.automation.closePage = async () => await Promise.reject(new Error('browser worker is closed'));
    made.tabs.loseWorker();
    arriving.reject(new Error('browser worker exited'));
    should((await opening) as Error).match({ message: 'browser worker exited' });
    await settled();
    await made.idle();

    should(made.count('close')).equal(1);
    should(made.service.overview()).match({ state: 'stopped' });
  });

  for (const [what, stray, closes] of [
    ['a blank tab an open made and never told of keeps nothing', { url: 'about:blank' }, 1],
    ['a tab nobody knows that shows something is somebody’s, though an open died too', { url: 'https://who.test/' }, 0],
    ['a blank popup of a page nobody owns is somebody’s too', { url: 'about:blank', openerId: 'unknown' }, 0],
    [
      'a tab whose capture is withheld may show anything, so it is somebody’s though it reports a blank address',
      { url: 'about:blank', title: '[capture withheld]' },
      0,
    ],
  ] as const)
    it(`${what}`, async () => {
      const made = world();
      await made.service.openPage('s1', 'app');
      made.tabs.automation.newPage = async () => {
        made.tabs.pages.push({ id: 'stray', title: '', ...stray });
        made.tabs.loseWorker();
        throw new Error('browser worker exited');
      };
      should(await made.service.openPage('s1', 'late').catch((error: unknown) => (error as Error).message)).equal(
        'browser worker exited',
      );
      await settled();
      await made.idle();

      should(made.count('close')).equal(closes);
    });

  it('a blank tab counts again once it goes somewhere', async () => {
    const made = world();
    const { newPage } = made.tabs.automation;
    await made.service.openPage('s1', 'app');
    made.tabs.automation.newPage = async () => {
      made.tabs.pages.push({ id: 'stray', title: '', url: 'about:blank' });
      throw new Error('browser newPage timed out');
    };
    await made.service.openPage('s1', 'late').catch(() => undefined);
    made.tabs.automation.newPage = newPage;
    await made.service.status('s1');
    made.tabs.pages = made.tabs.pages.map(page => (page.id === 'stray' ? { ...page, url: 'https://who.test/' } : page));
    await made.idle();
    should(made.count('close')).equal(0);
  });

  for (const person of [false, true])
    it(`a worker that dies as it says it is ready drives nothing, and the browser ${person ? 'a person used stays' : 'only ferrets used goes'}`, async () => {
      const made = world();
      await made.service.openPage('s1', 'app', { person });
      await made.service.status('s1');
      made.tabs.automation.reattach = async () => {
        made.tabs.calls.push('reattach');
        // Told before the start itself is answered: both were in one chunk.
        made.tabs.automation.location = async () => await Promise.reject(new Error('browser worker is closed'));
        for (const listener of made.tabs.workerLost) listener();
      };
      made.tabs.loseWorker();
      await settled();

      should(made.count('close')).equal(person ? 0 : 1);
      if (!person) return;
      // Undriven, not healthy: what needs it is refused in words at once, and no other worker is started before the pause.
      should(await made.service.openPage('s1', 'docs').catch((error: unknown) => (error as Error).message)).match(
        /still open/u,
      );
      await made.idle();
      should(made.count('reattach')).equal(1);
      should(made.count('close')).equal(0);
    });

  it('is ended by the person’s order though nothing drives it, and by Chrome’s own end', async () => {
    const stopped = world();
    await stopped.service.openPage('s1', 'app', { person: true });
    stopped.tabs.reattachFailure = new Error('no worker');
    stopped.tabs.loseWorker();
    await settled();
    await stopped.service.closeAll();
    should(stopped.service.overview()).match({ state: 'stopped' });

    const died = world();
    await died.service.openPage('s1', 'app', { person: true });
    died.tabs.loseWorker();
    died.tabs.die();
    await settled();
    should(died.service.overview()).match({ state: 'stopped' });
  });

  it('reclaims a browser whose every tab is closed: a list of none is a list', async () => {
    const made = world();
    const app = await made.service.openPage('s1', 'app');
    made.tabs.chromeClose('p0');
    await settled();

    made.tabs.chromeClose(app.id);
    await settled();

    should(made.count('close')).equal(1);
  });
});
