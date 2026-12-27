import { describe, expect, it } from 'bun:test';
import { listenForSidePanels } from '../../../src/shell/side-panel-request.ts';
import {
  ASK_LATE,
  ASK_WAIT_MS,
  askWhenListening,
  besideWay,
  chatAddress,
} from '../../../src/references/open-beside.ts';

const base = {
  inSheet: false,
  workspaceHere: false,
  roomBeside: true,
  own: undefined,
  daemon: 'ws',
  ferret: 'zoe',
} as const;

describe('besideWay: how a press gets the tab SEEN', () => {
  it('asks only, in the chat itself', () => {
    expect(besideWay({ ...base, workspaceHere: true })).toBe('ask-only');
  });
  it("asks only, and leaves the item as it is, when its sheet stands over this ferret's chat on a wide window", () => {
    expect(besideWay({ ...base, inSheet: true, own: 'ws/zoe' })).toBe('ask-only');
  });
  it('goes to the chat as a new step on a phone, even with the sheet over that chat', () => {
    expect(besideWay({ ...base, inSheet: true, own: 'ws/zoe', roomBeside: false })).toBe('go-then-ask');
  });
  it("goes to the ferret's chat when the sheet stands over another page or another ferret", () => {
    expect(besideWay({ ...base, inSheet: true, own: null })).toBe('go-then-ask');
    expect(besideWay({ ...base, inSheet: true, own: 'ws/kai' })).toBe('go-then-ask');
  });
  it('goes to the chat from a page that is not a workspace (a task page, a topic page)', () => {
    expect(besideWay(base)).toBe('go-then-ask');
  });
  it('only asks when there is no ferret or no machine to go to', () => {
    expect(besideWay({ ...base, ferret: undefined })).toBe('ask-only');
    expect(besideWay({ ...base, daemon: undefined, inSheet: true })).toBe('ask-only');
  });
  it('names the chat by its address', () => {
    expect(chatAddress('ws', 'zoe')).toBe('/d/ws/ferrets/zoe/chat');
  });
});

/** A clock the test moves: `tick(ms)` runs the interval as often as it would have fired. */
const fakeClock = (path: { current: string }) => {
  let now = 0;
  let fn: (() => void) | undefined;
  return {
    clock: {
      now: () => now,
      every: (run: () => void) => {
        fn = run;
        return () => {
          fn = undefined;
        };
      },
      path: () => path.current,
    },
    tick: (ms: number) => {
      for (let spent = 0; spent < ms; spent += 100) {
        now += 100;
        fn?.();
      }
    },
  };
};

describe('askWhenListening: the ask waits for the chat, never a guess', () => {
  it('asks when a chat that mounts after 2 s listens, not before', () => {
    const path = { current: '/d/ws/ferrets/zoe/chat' };
    const { clock, tick } = fakeClock(path);
    const asked: string[] = [];
    const said: string[] = [];
    askWhenListening(
      { daemon: 'wsx', ferret: 'zoe', path: path.current },
      () => asked.push('ask'),
      clock,
      text => said.push(text),
    );
    tick(2_000);
    expect(asked).toEqual([]);
    const stop = listenForSidePanels('wsx', 'zoe', () => undefined);
    tick(100);
    expect(asked).toEqual(['ask']);
    expect(said).toEqual([]);
    stop();
  });
  it('says one sentence, once, when no chat listens within the wait, and asks nothing', () => {
    const path = { current: '/d/ws/ferrets/kai/chat' };
    const { clock, tick } = fakeClock(path);
    const asked: string[] = [];
    const said: string[] = [];
    askWhenListening(
      { daemon: 'wsx', ferret: 'kai', path: path.current },
      () => asked.push('ask'),
      clock,
      text => said.push(text),
    );
    tick(ASK_WAIT_MS + 1_000);
    expect(asked).toEqual([]);
    expect(said).toEqual([ASK_LATE]);
  });
  it('drops the ask when another page is opened meanwhile, silently (the person moved on)', () => {
    const path = { current: '/d/ws/ferrets/zoe/chat' };
    const { clock, tick } = fakeClock(path);
    const said: string[] = [];
    askWhenListening(
      { daemon: 'wsx', ferret: 'zoe', path: '/d/ws/ferrets/zoe/chat' },
      () => undefined,
      clock,
      text => said.push(text),
    );
    path.current = '/d/ws/board';
    tick(ASK_WAIT_MS + 1_000);
    expect(said).toEqual([]);
  });
});
