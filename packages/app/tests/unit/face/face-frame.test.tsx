/**
 * The app's side of a face: whom it believes, what it passes on, and when it takes the frame away. That the frame is CONFINED is for a real
 * browser (`conversation/tests/integration/app/fy-render-html.security.test.ts`).
 */
import { afterEach, beforeEach, describe, test } from 'bun:test';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { FaceFrame, type FaceFrameProps } from '../../../src/face/frame/face-frame.tsx';
import type { FrameToApp } from '../../../src/face/frame/port.ts';
import { ensureDom, installManualClock, interact, type ManualClock, render, run } from '../../../src/testing/index.ts';

ensureDom();

const WORLD: FaceFrameProps['world'] = {
  dark: true,
  ferrets: [{ asks: 0, harness: 'claude', id: 1, minutes: 3, name: 'Wren', state: 'working' }],
  height: 400,
  needsYou: 0,
  phone: false,
  still: false,
  width: 600,
};
const FILE = { code: "face(() => '<p>x</p>')", codeLine: 4, css: 'p{}', cssLine: 3, title: 'Garden' };

let clock: ManualClock;
let tree: ReactTestRenderer | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  run(() => tree?.unmount());
  tree = null;
  clock.restore();
});
const wait = async (milliseconds: number): Promise<void> =>
  await interact(async () => {
    for (let left = milliseconds; left > 0; left -= 50) {
      clock.advance(Math.min(50, left));
      for (let turn = 0; turn < 2; turn += 1) await new Promise<void>(done => setImmediate(done));
    }
  });

/** Mounts the part around a pretended frame, and plays the shell in it. */
const start = async (given: Partial<FaceFrameProps> = {}, before?: () => Promise<void>) => {
  const log: unknown[][] = [];
  const note =
    (what: string) =>
    (...more: unknown[]): void => {
      log.push([what, ...more.filter(one => one !== undefined)]);
    };
  const ports: MessagePort[] = [];
  const loads = new Set<() => void>();
  const window_ = {
    postMessage: (_message: unknown, _to: string, ports_?: MessagePort[]) => ports.push(...(ports_ ?? [])),
  };
  const node = {
    addEventListener: (_kind: string, hear: () => void) => loads.add(hear),
    contentWindow: window_,
    removeEventListener: (_kind: string, hear: () => void) => loads.delete(hear),
    src: '',
  };
  const element = (props: Partial<FaceFrameProps>) => (
    <FaceFrame
      file={FILE}
      onClose={note('close')}
      onEnded={note('ended')}
      onEscape={note('escape')}
      onGo={note('go')}
      onOpen={note('open')}
      onParts={note('parts')}
      onProblem={note('problem')}
      onReady={note('ready')}
      paint={{ scheme: 'dark', tokens: { fg: 'red' } }}
      shown
      title="Garden"
      world={WORLD}
      {...given}
      {...props}
    />
  );
  const mounted = render(element({}), { createNodeMock: () => node });
  tree = mounted;
  const announce = (data: unknown, source: unknown): void =>
    run(() => {
      window.dispatchEvent(Object.assign(new MessageEvent('message', { data }), { source }));
    });
  await before?.();
  announce({ kind: 'shell-ready' }, { postMessage: () => undefined });
  announce({ kind: 'hello' }, window_);
  should(ports).have.length(0);
  announce({ kind: 'shell-ready' }, window_);
  announce({ kind: 'shell-ready' }, window_);
  should(ports).have.length(1);
  const heard: { kind: string; world?: { needsYou: number } }[] = [];
  const [port] = ports;
  if (port === undefined) throw new Error('no port');
  port.onmessage = event => heard.push(event.data);
  await wait(50);
  return {
    heard,
    load: () =>
      run(() => {
        for (const hear of loads) hear();
      }),
    log,
    node,
    say: async (message: FrameToApp | object) => {
      port.postMessage(message);
      await wait(50);
    },
    set: (props: Partial<FaceFrameProps>) => run(() => mounted.update(element(props))),
    tree: mounted,
  };
};

describe('a face in the app', () => {
  test('should give one private port to its own frame, and the file, the world and the colours over it', async () => {
    const { heard, node, tree: mounted } = await start();
    should(node.src).equal('/fy-face.html');
    const { props } = mounted.root.findByType('iframe');
    should(props.sandbox).equal('allow-scripts');
    should(heard[0]).eql({
      code: FILE.code,
      codeLine: 4,
      css: 'p{}',
      kind: 'start',
      paint: { scheme: 'dark', tokens: { fg: 'red' } },
      world: WORLD,
    });
  });

  test('should pass on what the frame may say, and nothing else', async () => {
    const { log, say } = await start();
    await say({ kind: 'drawn' });
    await say({ kind: 'drawn' });
    await say({ id: 1, kind: 'open' });
    await say({ id: 2, kind: 'open' });
    await say({ kind: 'go', place: 'settings' });
    await say({ kind: 'go', place: 'board' });
    await say({ id: 1, kind: 'approve' });
    await say({ kind: 'escape' });
    should(log).eql([['ready'], ['open', 1], ['go', 'board'], ['escape']]);
  });

  test('should hear no press of a face that is not shown', async () => {
    const { heard, log, say, set, tree: mounted } = await start();
    set({ shown: false });
    await wait(50);
    should(heard.at(-1)).eql({ kind: 'shown', shown: false });
    should(mounted.root.findByType('iframe').props.inert).be.true();
    await say({ id: 1, kind: 'open' });
    await say({ kind: 'close' });
    should(log).eql([]);
  });

  test('should send at most four worlds a second, and always the last one', async () => {
    const { heard, set } = await start();
    for (let turn = 1; turn <= 20; turn += 1) {
      set({ world: { ...WORLD, needsYou: turn } });
      await wait(50);
    }
    await wait(300);
    const worlds = heard.filter(({ kind }) => kind === 'world');
    should(worlds.length).be.within(2, 6);
    should(worlds.at(-1)?.world?.needsYou).equal(20);
  });

  test('should keep back a world with anything in it that a face must not know', async () => {
    const { heard, log, set } = await start();
    set({ world: { ...WORLD, title: 'Fix the sign-in' } as unknown as FaceFrameProps['world'] });
    await wait(400);
    should(JSON.stringify(heard)).not.containEql('sign-in');
    should(log[0]?.[0]).equal('problem');
  });

  test('should end a frame that says nothing any more, once, and take it away', async () => {
    const { log, say, tree: mounted } = await start();
    for (let turn = 0; turn < 8; turn += 1) {
      await say({ kind: 'beat' });
      await wait(950);
    }
    should(log).eql([]);
    await wait(8_000);
    should(log).eql([['ended', 'closed']]);
    should(mounted.root.findAllByType('iframe')).have.length(0);
  });

  test('should end a frame that was sent somewhere else', async () => {
    const { load, log } = await start();
    load();
    should(log).eql([]);
    load();
    load();
    should(log).eql([['ended', 'left']]);
  });

  describe('an app that stands still', () => {
    let gone = 0;
    let slept = 0;
    beforeEach(() => {
      gone = 0;
      slept = 0;
    });
    /** Both clocks of the page, further by what it lost. A computer that sleeps stops the second one, and only the first jumps. */
    const withClocks = async (body: () => Promise<void>): Promise<void> => {
      const [date, since] = [Date.now, performance.now];
      Date.now = () => date() + gone + slept;
      performance.now = () => since.call(performance) + gone;
      try {
        await body();
      } finally {
        Date.now = date;
        performance.now = since;
      }
    };
    /** Each turn the app loses `lost` milliseconds and then goes on for `rest`; the frame itself says that it lives. */
    const stand = async (
      { say }: Awaited<ReturnType<typeof start>>,
      turns: number,
      lost: number,
      rest: number,
    ): Promise<void> =>
      await withClocks(async () => {
        for (let turn = 0; turn < turns; turn += 1) {
          gone += lost;
          for (let left = rest; left > 0; left -= 500) {
            await say({ kind: 'beat' });
            await wait(450);
          }
        }
      });
    /**
     * An app of a phone that goes behind another one: its clock stops at once, so nothing looks while it is away. With `looks` it still runs a
     * moment after it was told, as a browser on a computer does.
     */
    const leave = async (away: number, clockFirst: boolean, before = 0, looks = false): Promise<void> => {
      const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      let state = 'hidden';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      const tell = (): void => run(() => void document.dispatchEvent(new Event('visibilitychange')));
      try {
        await withClocks(async () => {
          gone += before;
          tell();
          if (looks) await wait(600);
          gone += away;
          state = 'visible';
          if (clockFirst) await wait(500);
          tell();
        });
      } finally {
        if (own === undefined) Reflect.deleteProperty(document, 'visibilityState');
        else Object.defineProperty(document, 'visibilityState', own);
      }
    };

    for (const [what, clockFirst] of [
      ['the browser says so first', false],
      ['its clock runs first', true],
    ] as const)
      test(`should not blame the face for the time the app was behind another one, when ${what}`, async () => {
        const face = await start();
        for (const away of [4_000, 20_000, 90_000, 90_000, 3_600_000]) {
          await leave(away, clockFirst);
          await stand(face, 1, 0, 1_500);
        }
        should(face.log).eql([]);
        // A face that burns after that is ended as ever.
        await stand(face, 2, 2_000, 1_000);
        should(face.log).eql([['ended', 'slow']]);
      });

    test('should forgive a phone that stopped a busy app and could tell it only after a minute and more', async () => {
      const face = await start();
      for (const before of [90_000, 90_000]) {
        await leave(0, false, before);
        await stand(face, 1, 0, 1_500);
      }
      should(face.log).eql([]);
    });

    for (const told of ['freeze', 'pagehide'])
      test(`should look again by itself when the browser told "${told}" and never the coming back`, async () => {
        const face = await start();
        run(() => void (told === 'freeze' ? document : window).dispatchEvent(new Event(told)));
        gone += 20_000;
        await stand(face, 1, 0, 1_500);
        should(face.log).eql([]);
        await stand(face, 2, 2_000, 1_000);
        should(face.log).eql([['ended', 'slow']]);
      });

    test('should not blame the face for a computer that slept and told nobody, however often', async () => {
      const face = await start();
      for (const away of [8_000, 90_000, 90_000, 3_600_000]) {
        slept += away;
        await stand(face, 1, 0, 1_500);
      }
      should(face.log).eql([]);
      await stand(face, 2, 2_000, 1_000);
      should(face.log).eql([['ended', 'slow']]);
    });

    test('should end a face that burns although somebody goes to another app every few seconds', async () => {
      const face = await start();
      await stand(face, 2, 1_000, 500);
      await leave(500, false, 0, true);
      should(face.log).eql([]);
      await stand(face, 2, 1_000, 500);
      should(face.log).eql([['ended', 'slow']]);
    });

    test('should end the face, also when every pause is short', async () => {
      const face = await start();
      await stand(face, 12, 400, 500);
      should(face.log).eql([['ended', 'slow']]);
    });

    test('should end the face although it rests between two long pauses', async () => {
      const face = await start();
      await stand(face, 2, 2_000, 2_000);
      should(face.log).eql([['ended', 'slow']]);
    });

    test('should not blame the face for what the app lost before it began', async () => {
      const lose = async (): Promise<void> => {
        gone += 2_000;
        await wait(600);
      };
      await withClocks(async () => {
        const face = await start({}, lose);
        await lose();
        should(face.log).eql([]);
      });
    });

    test('should look while the face is hidden too', async () => {
      const face = await start({ shown: false });
      await stand(face, 2, 2_000, 2_000);
      should(face.log).eql([['ended', 'slow']]);
    });

    test('should forgive one pause now and then, and a computer that slept once', async () => {
      const face = await start();
      await stand(face, 3, 1_200, 16_000);
      await stand(face, 1, 3_600_000, 3_000);
      should(face.log).eql([]);
      await stand(face, 1, 90_000, 2_000);
      should(face.log).eql([['ended', 'slow']]);
    });
  });
});
