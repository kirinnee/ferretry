import { afterEach, describe, expect, it } from 'bun:test';
import { createWardenHomeStore } from '../../../app/lib/warden-home-read.ts';
import { wardenStatus } from '../../support/app/warden.ts';

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

let stop: () => void = () => undefined;
afterEach(() => stop());

/** The shared status read with a tab a test can hide and show. */
const rig = async () => {
  let hidden = false;
  let shown: () => void = () => undefined;
  let reads = 0;
  let down = false;
  const client = {
    call: async () => {
      reads += 1;
      if (down) throw new Error('down');
      return wardenStatus({ notices: [], ferretNotices: [] } as never);
    },
  } as never;
  const store = createWardenHomeStore(client, {
    isHidden: () => hidden,
    every: () => () => undefined,
    whenShown: listener => {
      shown = listener;
      return () => undefined;
    },
  });
  stop = store.subscribe(() => undefined);
  await settle();
  return {
    said: () => store.snapshot() as { readonly checking?: boolean; readonly newestFailed?: boolean },
    reads: () => reads,
    fail: () => {
      down = true;
    },
    hide: () => {
      hidden = true;
    },
    linkBack: async () => {
      store.back(Date.now() + 1);
      await settle();
    },
    show: async () => {
      hidden = false;
      shown();
      await settle();
    },
  };
};

describe('the link comes back while a read is still out', () => {
  it('should not take that older answer as sure, and read once more', async () => {
    const answers: (() => void)[] = [];
    const client = {
      call: async () => {
        await new Promise<void>(resolve => answers.push(resolve));
        return wardenStatus({ notices: [], ferretNotices: [] } as never);
      },
    } as never;
    const store = createWardenHomeStore(client, { isHidden: () => false, every: () => () => undefined });
    stop = store.subscribe(() => undefined);
    store.back(Date.now());
    await settle();
    expect(answers).toHaveLength(1);
    answers[0]?.();
    await settle();
    expect(store.snapshot()).toMatchObject({ kind: 'ok', checking: true });
    expect(answers).toHaveLength(2);
    answers[1]?.();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    expect(store.snapshot()).not.toHaveProperty('checking');
    expect(answers).toHaveLength(2);
  });
});

describe('two polls out at once', () => {
  it('should let only the newer one count, whether the older one answers or fails', async () => {
    for (const fails of [false, true]) {
      const answers: ((ok: boolean) => void)[] = [];
      let tick: () => void = () => undefined;
      const client = {
        call: async () => {
          const at = answers.length;
          const ok = await new Promise<boolean>(resolve => answers.push(resolve));
          if (!ok) throw new Error('down');
          return wardenStatus({ fingerprint: `poll ${String(at)}` });
        },
      } as never;
      const store = createWardenHomeStore(client, {
        isHidden: () => false,
        every: run => {
          tick = run;
          return () => undefined;
        },
      });
      stop = store.subscribe(() => undefined);
      tick();
      await settle();
      expect(answers).toHaveLength(2);
      answers[1]?.(true);
      await settle();
      answers[0]?.(!fails);
      await settle();
      expect(store.snapshot()).toMatchObject({ kind: 'ok', status: { fingerprint: 'poll 1' } });
      expect(store.snapshot()).not.toHaveProperty('newestFailed');
      stop();
    }
  });
});

describe('the tab is shown again soon after a good read', () => {
  it('should read again when the link came back while it was hidden, and not stay on "Checking"', async () => {
    const tab = await rig();
    tab.hide();
    await tab.linkBack();
    expect(tab.said().checking).toBe(true);
    await tab.show();
    expect(tab.reads()).toBe(2);
    expect(tab.said().checking).toBeUndefined();
  });

  it('should read nothing when the answer is not in doubt', async () => {
    const tab = await rig();
    tab.hide();
    await tab.show();
    expect(tab.reads()).toBe(1);
  });

  it('should say it could not check when that read fails', async () => {
    const tab = await rig();
    tab.hide();
    await tab.linkBack();
    tab.fail();
    await tab.show();
    expect(tab.said().newestFailed).toBe(true);
    expect(tab.said().checking).toBeUndefined();
  });
});
