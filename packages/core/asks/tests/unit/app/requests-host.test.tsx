/**
 * The Requests modal (Asks' `shell.background` host), over a fake request kind: waiting cards one at a time, the lowest
 * and the oldest first; a tap (or `openRequest`) that names an ask opens that exact card; a stale card is
 * observed the moment it opens; one modal at a time app-wide; a locked machine says so; and nothing secret is drawn.
 * Vault's own kind (code first, the input form) is proved in Vault's tests: the two meet only through the shell's seam.
 */
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import {
  type BackgroundViewProps,
  COMING_MS,
  expectRequestOnScreen,
  forgetStoodPress,
  holdRequestOnScreen,
  openRequest,
  RequestButtons,
  settleRequestComing,
  type RequestCard,
  type RequestKind,
  useRegisterRequestKind,
  useRequestsWait,
} from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  mount,
  must,
  ShellContext,
} from '@ferretry/app/testing';
import { Button } from '@ferretry/app/ui';
import { isPageInUse } from '@ferretry/app/testing/shell';
import { useState } from 'react';
import { listKind } from '../../../app/features/requests/kind-reads.ts';
import { forgetPageQuiet, PAGE_QUIET_MS } from '../../../app/features/requests/page-tap-guard.ts';
import { forgetKeysAndPresses, POPUP } from '../../../app/features/requests/popup-guards.ts';
import { RequestsHost } from '../../../app/features/requests/requests-host.tsx';
import {
  askFromUrl,
  chooseCard,
  isStale,
  leftWords,
  orderCards,
  runsOutNext,
  TAP_WAIT,
} from '../../../app/features/requests/requests-model.ts';
import {
  forgetColdAsk,
  REQUESTS_MODAL_ATTRIBUTE,
  takeColdAsk,
  tappedAsks,
} from '../../../app/features/requests/requests-seat.ts';

ensureDom();

const NOW = Date.parse('2026-11-24T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const STALE_MS = 60_000;
/** The machines that want the unlock, as one list each: the shell gives the same list until it changes. */
const LOCKED: readonly string[] = ['m'];
const NOT_LOCKED: readonly string[] = [];

/** A card whose drawing has one button that finishes it, and one that asks for a re-read. */
const card = (key: string, patch: Partial<RequestCard> = {}): RequestCard => ({
  key,
  ask: `A${key.toUpperCase().charCodeAt(0) - 64}`,
  pending: true,
  raisedAt: ago(5_000),
  title: `Card ${key}`,
  render: ({ onDone, onRefresh }) => (
    <div data-fake-card={key}>
      <button data-fake-done="" onClick={() => onDone()} type="button">
        done
      </button>
      <button data-fake-refresh="" onClick={onRefresh} type="button">
        refresh
      </button>
      <button data-fake-press="" type="button">
        press
      </button>
    </div>
  ),
  ...patch,
});
const code = (key: string, patch: Partial<RequestCard> = {}): RequestCard =>
  card(key, { runsOutAt: ago(-150_000), ...patch });

/** A machine's kind over a list the test can change; `lists` counts the reads. */
function rig(initial: readonly RequestCard[]) {
  let open = [...initial];
  let changed: (() => void) | undefined;
  const state = { lists: 0, active: 0, maxActive: 0, delay: 0, fail: false as boolean | Error, hang: false };
  const kind: RequestKind = {
    list: () => {
      state.lists += 1;
      if (state.hang) return new Promise(() => undefined);
      if (state.fail !== false)
        return Promise.reject(state.fail === true ? new Error('could not reach this machine') : state.fail);
      if (state.delay === 0) return Promise.resolve(open);
      // A slow read answers with what the machine held when the read BEGAN.
      const answer = open;
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      return new Promise(resolve => {
        setTimeout(() => {
          state.active -= 1;
          resolve(answer);
        }, state.delay);
      });
    },
    subscribe: listener => {
      changed = listener;
      return () => {
        changed = undefined;
      };
    },
  };
  return {
    kind,
    state,
    raise: (next: RequestCard) => {
      open = [...open, next];
      changed?.();
    },
    /** One change: the card with this key becomes `next` (the daemon swaps it in one step). */
    replace: (key: string, next: RequestCard) => {
      open = open.map(each => (each.key === key ? next : each));
      changed?.();
    },
    drop: (key: string) => {
      open = open.filter(each => each.key !== key);
      changed?.();
    },
  };
}

/** A kind registered on its own, apart from the host (a plugin's background view mounts when it likes). */
function Registrar({ daemon, id, kind }: { readonly daemon: string; readonly id: string; readonly kind: RequestKind }) {
  useRegisterRequestKind(daemon, id, kind);
  return null;
}

function Machine({ daemon, kind }: { readonly daemon: string; readonly kind: RequestKind }) {
  const props = { daemon, client: {} as never } satisfies BackgroundViewProps;
  useRegisterRequestKind(daemon, 'fake', kind);
  return <RequestsHost {...props} />;
}

const settle = async (): Promise<void> => {
  await interact(async () => {
    await new Promise(resolve => setImmediate(resolve));
  });
};
const click = async (element: Element | null): Promise<void> => {
  const target = must(element, 'a clickable') as HTMLElement;
  await interact(() => target.click());
};
const shown = (): string | null =>
  document.body.querySelector('[data-requests-modal-card]')?.getAttribute('data-requests-modal-card') ?? null;
/** The quiet bar's Open: the window opens only when a person presses for it. */
const openBar = async (): Promise<void> => {
  await interact(() => (document.body.querySelector('[data-requests-bar-open]') as HTMLElement | null)?.click());
  await settle();
};
/** A pointer event of one finger or mouse (the guard reads `pointerId`). */
const pointer = (type: string, pointerId: number): Event => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
};
/** One whole tap on the page: down, up, and the click after it. `down`/`up` leave one out: a press the page already had, or one it still has. */
const tapOn = async (target: HTMLElement, id: number, parts: { down?: boolean; up?: boolean } = {}): Promise<void> => {
  if (parts.down !== false) await interact(() => target.dispatchEvent(pointer('pointerdown', id)));
  if (parts.up !== false) {
    await interact(() => target.dispatchEvent(pointer('pointerup', id)));
    await interact(() => target.click());
  }
};
const bar = (): Element | null => document.body.querySelector('[data-requests-bar]');
const notNow = (): Element | null => document.body.querySelector('[aria-label="Later"]');
const dialogs = (): number => document.body.querySelectorAll('[role="dialog"]').length;

// The slow reads and the waits for them run on a clock the test moves: no real time is spent.
let clock: ManualClock;
// The rows below the first describe are about the press-only way of opening a window; "somebody types without a pause" is that way, and
// no card is dead for a moment. The describe at the end of this file is the window that comes by itself.
const POPUP_AT_START = { ...POPUP };
beforeEach(() => {
  POPUP.pauseMs = Number.POSITIVE_INFINITY;
  POPUP.liveAfterMs = 0;
  forgetKeysAndPresses();
  forgetPageQuiet();
  forgetStoodPress();
  window.sessionStorage.clear();
  const date = Date.now;
  clock = installManualClock();
  Date.now = date; // the suite sets the system time itself (`setSystemTime`), which a card's freshness reads
});
afterEach(() => {
  Object.assign(POPUP, POPUP_AT_START);
  forgetKeysAndPresses();
  forgetPageQuiet();
  window.sessionStorage.clear();
  setSystemTime();
  clock.restore();
  tappedAsks.take('m');
  window.history.replaceState(null, '', '/');
  forgetColdAsk();
});

describe('the Requests modal', () => {
  it('shows nothing while no card is waiting, and no signal', async () => {
    const world = rig([]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(document.body.querySelector('[data-requests-modal]')).toBeNull();
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('a kind that comes later is read, and those that were here are not read again', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([card('a')]);
    const late = rig([card('b')]);
    const Page = ({ both }: { readonly both: boolean }) => (
      <>
        <Machine daemon="m" kind={world.kind} />
        {both ? <Registrar daemon="m" id="late" kind={late.kind} /> : null}
      </>
    );
    const mounted = await mount(<Page both={false} />);
    try {
      await settle();
      // Later than any answer is reused.
      setSystemTime(new Date(NOW + 60_000));
      await mounted.render(<Page both />);
      await settle();
      expect([world.state.lists, late.state.lists]).toEqual([1, 1]);
      // It is still heard: a change is read.
      await interact(() => world.drop('a'));
      await settle();
      expect([world.state.lists, late.state.lists]).toEqual([2, 1]);
    } finally {
      await mounted.unmount();
    }
  });

  it('the page is not loaded anew by itself while the window stands: held from its opening until it goes', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect([shown(), isPageInUse()]).toEqual([null, false]);
      await openBar();
      expect([shown(), isPageInUse()]).toEqual(['a', true]);
      await click(notNow());
      await settle();
      expect([shown(), isPageInUse()]).toEqual([null, false]);
    } finally {
      await mounted.unmount();
    }
  });

  it('the row of answers stands at the foot of the window, outside the part that scrolls, and a press there is a press on the card', async () => {
    setSystemTime(new Date(NOW));
    let pressed = 0;
    const long = card('a', {
      render: ({ onDone }) => (
        <>
          <p data-long-words="">Many words.</p>
          <RequestButtons>
            <>
              <button data-the-yes="" type="button">
                Allow
              </button>
              <button
                data-the-no=""
                onClick={() => {
                  pressed += 1;
                  onDone();
                }}
                type="button"
              >
                No
              </button>
            </>
          </RequestButtons>
        </>
      ),
    });
    const world = rig([long]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      const body = document.body.querySelector('[data-dialog-body]');
      const no = document.body.querySelector('[data-the-no]');
      expect(body?.querySelector('[data-long-words]')).not.toBeNull();
      expect([body?.contains(no), no?.closest('[data-requests-answers]') !== null]).toEqual([false, true]);
      expect(document.body.querySelector('[data-requests-answers] [data-the-yes]')).not.toBeNull();
      // Nothing waits for the end of the card: the yes stands at the foot with the No.
      await click(no);
      expect(pressed).toBe(1);
      expect(document.body.querySelector('[data-requests-next]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('shows cards one at a time, the oldest first, and says what happened before the next', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([
      card('a'),
      card('b', { raisedAt: ago(20_000) }),
      card('c', { raisedAt: ago(40_000) }),
      card('d', { pending: false, raisedAt: ago(50_000) }),
    ]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      expect(document.body.querySelectorAll('[data-requests-modal-card]')).toHaveLength(1);
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 3');
      expect(document.documentElement.getAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe('open');

      await click(document.body.querySelector('[data-fake-done]'));
      await settle();
      // The card stays (it says what happened) until Next.
      expect(shown()).toBe('c');
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(shown()).toBe('b');

      await click(document.body.querySelector('[data-fake-done]'));
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(shown()).toBe('a');
      // The last card still says where it stands in the batch.
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('3 of 3');

      await click(document.body.querySelector('[data-fake-done]'));
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(document.body.querySelector('[data-requests-modal]')).toBeNull();
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps the open card when a new one comes, puts the new one at the end, and Next takes the next oldest', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([card('a', { raisedAt: ago(30_000) }), card('b', { raisedAt: ago(20_000) })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    const count = () => document.body.querySelector('[data-requests-more]')?.textContent;
    const next = async () => {
      await click(document.body.querySelector('[data-fake-done]'));
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
    };
    try {
      await settle();
      await openBar();
      expect([shown(), count()]).toEqual(['a', '1 of 2']);
      await interact(() => world.raise(code('c', { raisedAt: ago(0) })));
      await settle();
      expect([shown(), count()]).toEqual(['a', '1 of 3']);
      await next();
      expect([shown(), count()]).toEqual(['b', '2 of 3']);
      await next();
      expect([shown(), count()]).toEqual(['c', '3 of 3']);
    } finally {
      await mounted.unmount();
    }
  });

  describe('the line of a code that waits behind the open card', () => {
    const line = () => document.body.querySelector('[data-requests-runs-out]');
    const openIt = () => document.body.querySelector('[data-requests-open-now]');
    const waits = async (oldest: Partial<RequestCard>, run: (world: ReturnType<typeof rig>) => Promise<void>) => {
      // By the clock the test moves, which is where the time left is read.
      const runsOutAt = new Date(Date.now() + 150_000).toISOString();
      const world = rig([
        card('a', { raisedAt: ago(30_000), ...oldest }),
        code('b', { runsOutAt, title: '^A2 · Tal needs a code' }),
      ]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      POPUP.liveAfterMs = 500;
      try {
        await settle();
        await openBar();
        expect(shown()).toBe('a');
        await run(world);
      } finally {
        await mounted.unmount();
      }
    };

    it('says how long it has left, is dead for its first moment, opens the code on a press, and the older one comes after it', async () =>
      waits({}, async () => {
        expect(line()?.textContent).toBe('Also waiting: Tal needs a code, 2 min left');
        await click(openIt());
        expect(shown()).toBe('a');
        await interact(() => clock.advance(500));
        await click(openIt());
        await settle();
        expect([shown(), line()]).toEqual(['b', null]);
        await interact(() => clock.advance(500));
        await click(document.body.querySelector('[data-fake-done]'));
        await click(document.body.querySelector('[data-requests-next]'));
        await settle();
        expect(shown()).toBe('a');
      }));

    it('leaves no card while its answer is on its way, and works again when that answer was refused or no answer was pressed', async () => {
      let refused = (): void => undefined;
      const answering: RequestCard['render'] = ({ onRefresh }) => {
        const [isSending, setSending] = useState(false);
        refused = () => {
          setSending(false);
          onRefresh();
        };
        return (
          <div data-fake-card="a">
            <button data-fake-look="" type="button">
              look
            </button>
            <button data-fake-send="" disabled={isSending} onClick={() => setSending(true)} type="button">
              send
            </button>
          </div>
        );
      };
      const Drawn = (props: Parameters<RequestCard['render']>[0]) => <>{answering(props)}</>;
      await waits({ render: props => <Drawn {...props} /> }, async () => {
        const dead = () => (openIt() as HTMLButtonElement).disabled;
        await interact(() => clock.advance(1_000));
        await click(document.body.querySelector('[data-fake-send]'));
        await click(openIt());
        await settle();
        expect([shown(), dead()], 'just pressed').toEqual(['a', true]);
        await interact(() => clock.advance(10_000));
        expect([shown(), dead()], 'still on its way').toEqual(['a', true]);
        await interact(() => refused());
        await interact(() => clock.advance(1_000));
        expect(dead(), 'refused').toBe(false);
        await click(document.body.querySelector('[data-fake-look]'));
        await interact(() => clock.advance(4_000));
        expect(dead(), 'a press that sent nothing').toBe(false);
        await click(openIt());
        await settle();
        expect(shown()).toBe('b');
      });
    });

    it('clears typed words only on a second press, after it said so', async () =>
      waits(
        {
          render: () => (
            <div data-fake-card="a">
              <input aria-label="tick" defaultChecked={true} type="checkbox" />
              <input aria-label="words" defaultValue="roses" />
            </div>
          ),
        },
        async () => {
          await interact(() => clock.advance(500));
          await click(openIt());
          await settle();
          expect([shown(), line()?.textContent]).toEqual(['a', 'Press again. This clears what you typed.']);
          await click(openIt());
          expect(shown(), 'a second tap of the same finger clears nothing').toBe('a');
          await interact(() => clock.advance(500));
          await click(openIt());
          await settle();
          expect(shown()).toBe('b');
        },
      ));
  });

  it('closes a done card that asked for it by itself, after it said what happened', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([card('a', { leaveAfterMs: 3_000 })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      await interact(() => clock.advance(10_000));
      expect(shown()).toBe('a'); // nothing was decided: it never leaves
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await interact(() => clock.advance(2_900));
      expect(shown()).toBe('a');
      await interact(() => clock.advance(200));
      await settle();
      expect(document.body.querySelector('[data-requests-modal]')).toBeNull();
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  describe('a question that is answered closes the window, whichever comes first, the answer or the list', () => {
    /** The Save question of a sign-in: a name the card brought itself, and an answer that says what came of it. */
    const question = (key: string): RequestCard =>
      card(key, {
        leaveAfterMs: 2_500,
        render: ({ onDone }) => (
          <div data-fake-card={key}>
            <textarea data-request-prefilled="" defaultValue="login.example.com · sam" />
            <button data-fake-press="" onClick={() => onDone()} type="button">
              Save
            </button>
          </div>
        ),
      });

    it('closes after the answer when the list drops the question after it', async () => {
      setSystemTime(new Date(NOW));
      const world = rig([question('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await openBar();
        await click(document.body.querySelector('[data-fake-press]'));
        await interact(() => clock.advance(1_000));
        expect(shown()).toBe('a');
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(2_000));
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        await mounted.unmount();
      }
    });

    it('closes after the answer when the list dropped the question before it', async () => {
      setSystemTime(new Date(NOW));
      const world = rig([question('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await openBar();
        await click(document.body.querySelector('[data-fake-press]'));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(1_000));
        expect(dialogs()).toBe(1);
        await interact(() => world.drop('a'));
        await settle();
        expect(shown()).toBe('a');
        await interact(() => clock.advance(2_600));
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        await mounted.unmount();
      }
    });

    // Another card waits behind it: with none waiting the window closes at once, whatever stands in the box.
    it('gives way on a second open page, where nobody pressed, although the name the card brought itself stands in its box', async () => {
      const world = rig([question('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        expect(shown()).toBe('a');
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(1_000));
        expect(shown()).toBe('a');
        await interact(() => clock.advance(600));
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    it('keeps a second open page while the owner’s own words stand in the box: the mark is only for what the card put there', async () => {
      const typed = card('a', {
        render: () => (
          <div data-fake-card="a">
            <textarea defaultValue="login.example.com · my own name" />
          </div>
        ),
      });
      const world = rig([typed, card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(10_000));
        await settle();
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    });
  });

  it('does not leave while Details is open, and leaves once it is closed', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([
      card('a', {
        leaveAfterMs: 3_000,
        render: ({ onDone }) => (
          <div data-fake-card="a">
            <button data-fake-done="" onClick={() => onDone()} type="button">
              done
            </button>
            <details data-fake-details="">
              <summary>Details</summary>
              the whole text
            </details>
          </div>
        ),
      }),
    ]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      const details = must(document.body.querySelector<HTMLDetailsElement>('[data-fake-details]'), 'details');
      await interact(() => {
        details.open = true;
      });
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await interact(() => clock.advance(10_000));
      expect(shown()).toBe('a');
      await interact(() => {
        details.open = false;
      });
      await interact(() => clock.advance(4_000));
      await settle();
      expect(document.body.querySelector('[data-requests-modal]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('holds the window only for a mouse that MOVED over it after the answer, never for one that only lies there or a finger', async () => {
    setSystemTime(new Date(NOW));
    const realMatches = Element.prototype.matches;
    const putMatchesBack = rememberOwn(Element.prototype, 'matches');
    try {
      for (const [pointerType, leaves] of [
        ['mouse', false],
        ['touch', true],
        [undefined, true],
      ] as const) {
        // The page says :hover is on the window (a mouse lies over it, or a finger's last touch left it there).
        Element.prototype.matches = function (this: Element, selector: string): boolean {
          return selector === ':hover' ? this.hasAttribute('data-requests-modal') : realMatches.call(this, selector);
        } as never;
        const world = rig([card('a', { leaveAfterMs: 3_000 })]);
        const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
        try {
          await settle();
          await openBar();
          await click(document.body.querySelector('[data-fake-done]'));
          world.drop('a');
          await settle();
          if (pointerType !== undefined) {
            const move = new Event('pointermove', { bubbles: true });
            Object.defineProperty(move, 'pointerType', { value: pointerType });
            await interact(() =>
              must(document.body.querySelector('[data-requests-modal]'), 'the window').dispatchEvent(move),
            );
          }
          await interact(() => clock.advance(10_000));
          await settle();
          expect(document.body.querySelector('[data-requests-modal]') === null).toBe(leaves);
        } finally {
          await mounted.unmount();
        }
      }
    } finally {
      putMatchesBack();
    }
  });

  it('the page under a closing window takes no tap and no Enter or Space for half a second, then takes everything again', async () => {
    setSystemTime(new Date(NOW));
    forgetPageQuiet();
    const world = rig([card('a')]);
    let taps = 0;
    const mounted = await mount(
      <>
        <button data-page-button="" onClick={() => (taps += 1)} type="button">
          Merge
        </button>
        <Machine daemon="m" kind={world.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      // The window goes by a press (Close), and the second tap of a double tap lands on the page.
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(shown()).toBeNull();
      const page = must(document.body.querySelector<HTMLElement>('[data-page-button]'), 'the page button');
      await tapOn(page, 1);
      expect(taps).toBe(0);
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(enter));
      expect(enter.defaultPrevented).toBe(true);
      await interact(() => clock.advance(PAGE_QUIET_MS + 50));
      await tapOn(page, 2);
      expect(taps).toBe(1);
      // A key that was held down through the quiet time only repeats after it: still nothing, until it comes up.
      await interact(() => clock.advance(1));
      const again = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(again));
      expect(again.defaultPrevented).toBe(true);
      await interact(() => page.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true })));
      const fresh = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(fresh));
      expect(fresh.defaultPrevented).toBe(false);
    } finally {
      forgetPageQuiet();
      await mounted.unmount();
    }
  });

  it('a letting go is stopped only when its pressing down was: a press the page already had reaches it after the window goes', async () => {
    setSystemTime(new Date(NOW));
    forgetPageQuiet();
    const world = rig([card('a')]);
    let ups = 0;
    let taps = 0;
    const mounted = await mount(
      <>
        <button data-page-button="" onClick={() => (taps += 1)} onPointerUp={() => (ups += 1)} type="button">
          Talk
        </button>
        <Machine daemon="m" kind={world.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      const page = must(document.body.querySelector<HTMLElement>('[data-page-button]'), 'the page button');
      // The person holds the page's button; the window goes (answered on another device); they let go inside the half second.
      await tapOn(page, 7, { up: false });
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(shown()).toBeNull();
      await tapOn(page, 7, { down: false });
      expect(ups).toBe(1);
      expect(taps).toBe(1);
      // A press that began AND ended inside the half second is nothing, and its up does not reach the page either.
      await tapOn(page, 8);
      expect(ups).toBe(1);
      expect(taps).toBe(1);
      // A key that went down before the window went comes up through the quiet time; one that went down inside it does not.
      const keyup = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(keyup));
      expect(keyup.defaultPrevented).toBe(false);
      const down = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(down));
      expect(down.defaultPrevented).toBe(true);
      const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(up));
      expect(up.defaultPrevented).toBe(true);
    } finally {
      forgetPageQuiet();
      await mounted.unmount();
    }
  });

  it('a finger whose down fell inside the half second and whose made-up mouse events come after it is still nothing; a stopped tap with no click leaves the next click alone', async () => {
    setSystemTime(new Date(NOW));
    forgetPageQuiet();
    const world = rig([card('a')]);
    let taps = 0;
    const mounted = await mount(
      <>
        <button data-page-button="" onClick={() => (taps += 1)} type="button">
          Merge
        </button>
        <Machine daemon="m" kind={world.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      const page = must(document.body.querySelector<HTMLElement>('[data-page-button]'), 'the page button');
      // 450 ms: a finger goes down and up; the browser then makes up mousedown, mouseup and the click, at 550 ms (the quiet time is over).
      await interact(() => clock.advance(450));
      await interact(() => page.dispatchEvent(pointer('pointerdown', 3)));
      await interact(() => page.dispatchEvent(pointer('pointerup', 3)));
      await interact(() => clock.advance(100));
      const mouseDown = new Event('mousedown', { bubbles: true, cancelable: true });
      await interact(() => page.dispatchEvent(mouseDown));
      expect(mouseDown.defaultPrevented).toBe(true);
      await interact(() => page.dispatchEvent(new Event('mouseup', { bubbles: true, cancelable: true })));
      await interact(() => page.click());
      expect(taps).toBe(0);
      // A stopped tap whose click never came: a click much later (Enter, a screen reader) is a new press and passes.
      await interact(() => clock.advance(1_000));
      await interact(() => page.click());
      expect(taps).toBe(1);
    } finally {
      forgetPageQuiet();
      await mounted.unmount();
    }
  });

  it('a Space in a field that takes text is a letter and goes through; Enter there stays stopped, and Space on a button does too', async () => {
    setSystemTime(new Date(NOW));
    forgetPageQuiet();
    const world = rig([card('a')]);
    const mounted = await mount(
      <>
        <input data-page-field="" />
        <textarea data-page-area="" />
        <input data-page-box="" type="checkbox" />
        <button data-page-button="" type="button">
          Merge
        </button>
        <Machine daemon="m" kind={world.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      const key = async (target: Element | null, name: string): Promise<boolean> => {
        const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
        await interact(() => must(target, 'the target').dispatchEvent(event));
        return event.defaultPrevented;
      };
      expect(await key(document.body.querySelector('[data-page-field]'), ' ')).toBe(false);
      expect(await key(document.body.querySelector('[data-page-area]'), ' ')).toBe(false);
      expect(await key(document.body.querySelector('[data-page-field]'), 'Enter')).toBe(true);
      expect(await key(document.body.querySelector('[data-page-button]'), ' ')).toBe(true);
      // A box to tick is a press, not a letter.
      expect(await key(document.body.querySelector('[data-page-box]'), ' ')).toBe(true);
    } finally {
      forgetPageQuiet();
      await mounted.unmount();
    }
  });

  it('counts only what still waits: one Request says no count, also after Later and when it is opened again', async () => {
    setSystemTime(new Date(NOW));
    POPUP.pauseMs = 0;
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      const words = (): string => document.body.querySelector('[data-requests-more]')?.textContent ?? '';
      expect(shown()).toBe('a');
      expect(words()).toBe('');
      await click(document.body.querySelector('[data-requests-later]'));
      await settle();
      expect(shown()).toBeNull();
      await openBar();
      expect(shown()).toBe('a');
      expect(words()).toBe('');
    } finally {
      await mounted.unmount();
    }
  });

  it('does not leave when another card arrives just before the moment, and Next shows that card undecided', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([card('a', { leaveAfterMs: 3_000 })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      await click(document.body.querySelector('[data-fake-done]'));
      world.drop('a');
      await settle();
      await interact(() => clock.advance(2_999));
      world.raise(card('b'));
      await settle();
      await interact(() => clock.advance(30_000));
      expect(shown()).toBe('a');
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(shown()).toBe('b');
      await interact(() => clock.advance(30_000));
      expect(shown()).toBe('b');
    } finally {
      await mounted.unmount();
    }
  });

  it('leaves a done card where it is while another waits, and one that did not ask to leave', async () => {
    setSystemTime(new Date(NOW));
    for (const cards of [[card('a', { leaveAfterMs: 3_000 }), card('b', { raisedAt: ago(1_000) })], [card('a')]]) {
      const world = rig(cards);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await openBar();
        expect(shown()).toBe('a');
        await click(document.body.querySelector('[data-fake-done]'));
        await settle();
        await interact(() => clock.advance(30_000));
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    }
  });

  it('keeps a card past pending on screen while it is the one shown, and never offers it next', async () => {
    setSystemTime(new Date(NOW));
    const sending = card('a', { pending: true });
    const world = rig([sending]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('a');
      world.replace('a', card('a', { pending: false }));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('says so quietly when a card is raised while the app is open, and opens the window only for the person’s press', async () => {
    const world = rig([]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBeNull();
      expect(bar()).toBeNull();
      await interact(() => world.raise(card('a')));
      await settle();
      expect(dialogs()).toBe(0);
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
      expect(bar()?.textContent).toContain('Card a');
      await openBar();
      expect(shown()).toBe('a');
      expect(bar()).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('opens no window by itself for a request this device may not answer: it waits in the line, whose Open shows it', async () => {
    const machine = rig([card('a', { notHere: true })]);
    const mounted = await mount(<Machine daemon="mnh" kind={machine.kind} />);
    try {
      await settle();
      expect(shown()).toBeNull();
      await click(document.body.querySelector('[data-requests-bar] [data-requests-bar-open]'));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('opens exactly the card a notification tap or openRequest names (ask)', async () => {
    const world = rig([card('a'), code('c', { raisedAt: ago(9_000) })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      expect(shown()).toBe('a');
      await interact(() => openRequest({ daemon: 'm', ask: 'A3' }));
      await settle();
      expect(shown()).toBe('c');
    } finally {
      await mounted.unmount();
    }
  });

  it('leaves an ask whose own card is on the page out of the queue and out of the seat, and takes it back when the page goes', async () => {
    const world = rig([card('a'), card('b')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    let release: (() => void) | undefined;
    try {
      await settle();
      const first = shown();
      const other = first === 'a' ? 'b' : 'a';
      // The page draws the card that is up: the window leaves it and opens NOTHING by itself for the other ask while the
      // page draws one; the page's own card is not queued, and the other waits.
      release = holdRequestOnScreen('m', first === 'a' ? 'A1' : 'A2');
      await settle();
      expect(shown()).toBeNull();
      expect(dialogs()).toBe(0);
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
      // The other is drawn on the page too: nothing is left for the window, no dialog and no signal.
      const second = holdRequestOnScreen('m', other === 'a' ? 'A1' : 'A2');
      await settle();
      expect(shown()).toBeNull();
      expect(dialogs()).toBe(0);
      // One page goes, the other still draws: the window stays shut.
      second();
      await settle();
      expect(shown()).toBeNull();
      // The last page goes (its request was sent, or the owner went on): the other ask opens no window by itself.
      release();
      release = undefined;
      await settle();
      expect(shown()).toBeNull();
      expect(dialogs()).toBe(0);
      // It opens for the person's own press.
      await interact(() => openRequest({ daemon: 'm', ask: other === 'a' ? 'A1' : 'A2' }));
      await settle();
      expect(shown()).toBe(other);
    } finally {
      release?.();
      await mounted.unmount();
    }
  });

  it('opens no window for a tap on an ask whose card is on the page: it brings that card into view', async () => {
    const world = rig([card('a')]);
    const revealed: string[] = [];
    const release = holdRequestOnScreen('m', 'A1', () => revealed.push('A1'));
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(dialogs()).toBe(0);
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      expect(revealed).toEqual(['A1']);
      expect(dialogs()).toBe(0);
      expect(shown()).toBeNull();
    } finally {
      release();
      await mounted.unmount();
    }
  });

  describe('while the page says its card is coming', () => {
    /** Counts every moment a dialog is in the document, as the page opens: a window that stands for one frame is a flash. */
    const watchDialogs = () => {
      const seen = { windows: 0 };
      const observer = new MutationObserver(records => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (node instanceof Element && (node.matches('[role="dialog"]') || node.querySelector('[role="dialog"]')))
              seen.windows += 1;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return { seen, stop: () => observer.disconnect() };
    };

    it('never opens the window, in any render, when the window reads its list first and the card reads later', async () => {
      const world = rig([card('a')]);
      const watch = watchDialogs();
      const leave = expectRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      let release: (() => void) | undefined;
      try {
        await settle();
        expect(dialogs()).toBe(0);
        // The card has read: it holds the ask, and what was coming has come.
        release = holdRequestOnScreen('m', 'A1');
        await settle();
        expect(dialogs()).toBe(0);
        expect(watch.seen.windows).toBe(0);
      } finally {
        release?.();
        leave();
        watch.stop();
        await mounted.unmount();
      }
    });

    it('opens the window at once when the card says it will not come (a page that fails)', async () => {
      const world = rig([card('a')]);
      expectRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        expect(bar()).toBeNull();
        await interact(() => settleRequestComing('m', 'A1'));
        await settle();
        expect(shown()).toBeNull();
        await openBar();
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    });

    it('opens the window after 3 seconds when nothing ever comes (a page that hangs)', async () => {
      const world = rig([card('a')]);
      expectRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => clock.advance(COMING_MS - 100));
        await settle();
        expect(bar()).toBeNull();
        await interact(() => clock.advance(200));
        await settle();
        // Nothing ever came: the ask is the bar's again, and the window opens for the person's press.
        expect(shown()).toBeNull();
        await openBar();
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    });

    it('holds back only its own ask: another id, or the same id on another machine, still shows', async () => {
      const world = rig([card('a'), card('b')]);
      const away = expectRequestOnScreen('other', 'A1');
      const leave = expectRequestOnScreen('m', 'A2');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        // B (A2) is coming on this machine, so no bar and no window for it meanwhile; A1 drawn on ANOTHER machine holds
        // nothing back here: A waits in the bar.
        expect(shown()).toBeNull();
        expect(bar()?.textContent).toContain('Card a');
        leave();
        await settle();
        expect(bar()?.textContent).toContain('2 requests wait for you');
        await openBar();
        expect(shown()).toBe('a');
      } finally {
        away();
        leave();
        await mounted.unmount();
      }
    });
  });

  it('opens no window when the app was opened by a tap on an ask whose card is already on the page', async () => {
    window.history.replaceState(null, '', '/d/m?ask=A1');
    const world = rig([card('a'), card('b')]);
    const release = holdRequestOnScreen('m', 'A1');
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      // The tap named a card the page already draws: it is let go at once (it holds nothing), and the other ask waits
      // while the page draws one.
      expect(shown()).toBeNull();
      expect(dialogs()).toBe(0);
      // The page goes: both wait in Needs you, and no window opens by itself.
      release();
      await settle();
      expect(dialogs()).toBe(0);
      await interact(() => openRequest({ daemon: 'm', ask: 'A2' }));
      await settle();
      expect(document.body.querySelectorAll('[data-requests-modal-card]')).toHaveLength(1);
    } finally {
      release();
      await mounted.unmount();
    }
  });

  it('keeps showing an ask the page holds on ANOTHER machine, and one the page does not hold', async () => {
    const world = rig([card('a'), card('b')]);
    const away = holdRequestOnScreen('other', 'A1');
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(document.body.querySelectorAll('[data-requests-modal-card]')).toHaveLength(1);
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 2');
    } finally {
      away();
      await mounted.unmount();
    }
  });

  describe('two requests open, the page draws one of them', () => {
    it('opens no window by itself for the other ask, and says nothing is up (no dialog, no signal)', async () => {
      const world = rig([card('a'), card('b')]);
      const release = holdRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        expect(shown()).toBeNull();
        expect(dialogs()).toBe(0);
        expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
        // It stays so when a third ask is raised meanwhile.
        await interact(() => world.raise(card('c')));
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        release();
        await mounted.unmount();
      }
    });

    it('opens no window for a code that comes while the page draws another ask: a code is no exception', async () => {
      const world = rig([card('a')]);
      const release = holdRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => world.raise(code('c')));
        await settle();
        expect(dialogs()).toBe(0);
        release();
        await settle();
        // The page's request was sent (or left): the code waits for a person, and opens only for their press.
        expect(dialogs()).toBe(0);
        await interact(() => openRequest({ daemon: 'm', ask: 'A3' }));
        await settle();
        expect(shown()).toBe('c');
      } finally {
        await mounted.unmount();
      }
    });

    it('opens no window for the other ask when the page lets its request go (a Send there), and opens it for the person’s own press', async () => {
      const world = rig([card('a'), card('b')]);
      const release = holdRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        expect(dialogs()).toBe(0);
        release();
        await settle();
        await interact(() => clock.advance(8_000));
        expect(dialogs()).toBe(0);
        expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
        await interact(() => openRequest({ daemon: 'm', ask: 'A2' }));
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    it('keeps the open card when the list drops it before its answer, and never draws the other one in its place', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        expect(shown()).toBe('a');
        // The daemon tells the list BEFORE it answers the Send: A is gone, B waits, the answer has not come yet.
        await interact(() => world.drop('a'));
        await settle();
        expect(shown()).toBe('a');
        expect(document.body.querySelector('[data-fake-card="b"]')).toBeNull();
        // The answer comes: the card says what happened, and still no other card is drawn.
        await interact(() => must(document.body.querySelector<HTMLElement>('[data-fake-done]'), 'the answer').click());
        await settle();
        expect(shown()).toBe('a');
        expect(document.body.querySelector('[data-fake-card="b"]')).toBeNull();
        // The person's own press opens the other one.
        await interact(() => must(document.body.querySelector<HTMLElement>('[data-requests-next]'), 'Next').click());
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    it('a card that left the list with no press of this person behind it was answered elsewhere: after a moment the next one comes', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        expect(shown()).toBe('a');
        // Answered on another device: A is gone from the list, nobody here pressed anything.
        await interact(() => world.drop('a'));
        await settle();
        expect(shown()).toBe('a');
        // At once: its buttons are dead and the window says why; a moment later the next card comes.
        expect(document.body.querySelector('[data-requests-elsewhere]')?.textContent).toContain(
          'Answered or closed elsewhere',
        );
        expect(document.body.querySelector('[data-requests-card-box]')?.hasAttribute('inert')).toBe(true);
        await interact(() => clock.advance(1_000));
        await settle();
        expect(shown()).toBe('a');
        await interact(() => clock.advance(600));
        await settle();
        expect(shown()).toBe('b');
        expect(document.body.querySelector('[data-requests-elsewhere]')).toBeNull();
      } finally {
        await mounted.unmount();
      }
    });

    it('keeps the card answered elsewhere while half-written words stand in it, or another dialog is open over it', async () => {
      const typed = card('a', {
        render: () => (
          <div data-fake-card="a">
            <textarea data-fake-words="" defaultValue="half a sentence" />
          </div>
        ),
      });
      const world = rig([typed, card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(10_000));
        await settle();
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    });

    it('a Details toggle or a finger that scrolled is no answer on its way: a card dropped after them still gives way; a ticked box holds no words', async () => {
      const toggled = card('a', {
        render: () => (
          <div data-fake-card="a">
            <button aria-expanded="false" data-fake-details="" type="button">
              details
            </button>
            <input defaultChecked data-fake-tick="" type="checkbox" />
            <details>
              <summary data-fake-summary="">more</summary>
              <p>the rest</p>
            </details>
          </div>
        ),
      });
      const world = rig([toggled, card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await click(document.body.querySelector('[data-fake-details]'));
        // The real Details of a question is a summary, not a button.
        await click(document.body.querySelector('[data-fake-summary]'));
        await interact(() => clock.advance(3_000));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(2_000));
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    it('a card an answer was pressed on stays as last read however long its answer takes, and never says it was answered elsewhere', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await click(document.body.querySelector('[data-fake-press]'));
        await interact(() => clock.advance(15_000));
        await interact(() => world.drop('a'));
        await settle();
        expect(document.body.querySelector('[data-requests-elsewhere]')).toBeNull();
        await interact(() => clock.advance(20_000));
        await settle();
        expect(shown()).toBe('a');
      } finally {
        await mounted.unmount();
      }
    });

    it('a press that came back as refused lets the card go: answered elsewhere after it, the card gives way', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await click(document.body.querySelector('[data-fake-press]'));
        // The press did not go through: the card asks the window to read again.
        await click(document.body.querySelector('[data-fake-refresh]'));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(2_000));
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    /** A card like the real ones: its button works (or stands greyed) until its answer is there, and it has a choice in it. */
    const answering = (reports = true, greyed = false) => {
      const say = { refused: (): void => undefined, done: (): void => undefined };
      const Drawn = ({ onDone, onRefresh }: Parameters<RequestCard['render']>[0]) => {
        const [sending, setSending] = useState(false);
        say.refused = () => {
          setSending(false);
          if (reports) onRefresh();
        };
        say.done = () => onDone();
        return (
          <div data-fake-card="a">
            {/* biome-ignore lint/a11y/useSemanticElements: the choices of a card are buttons with this role */}
            <button aria-checked={false} data-fake-choice="" role="radio" type="button">
              1 hour
            </button>
            <Button
              busy={sending && !greyed}
              data-fake-send=""
              disabled={sending && greyed}
              onClick={() => setSending(true)}
              type="button"
            >
              send
            </Button>
          </div>
        );
      };
      return {
        say,
        patch: { render: props => <Drawn {...props} />, staysForAnswer: true } satisfies Partial<RequestCard>,
      };
    };

    it.each([
      ['refused', true, false],
      // No word of the card, and no button at work: nothing is on its way.
      ['refused, and the card does not say so', false, false],
      ['refused, another card waits', true, true],
      ['only a choice was made', undefined, false],
      ['only a choice was made, another card waits', undefined, true],
    ] as const)(
      'answered on another device after a press here that sent nothing (%s): the card goes',
      async (_, reports, waiting) => {
        const { say, patch } = answering(reports);
        const world = rig([card('a', patch), ...(waiting ? [card('b')] : [])]);
        const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
        try {
          await settle();
          await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
          await settle();
          await click(document.body.querySelector(reports === undefined ? '[data-fake-choice]' : '[data-fake-send]'));
          if (reports !== undefined) await interact(() => say.refused());
          await settle();
          expect(shown()).toBe('a');
          // At once after it, while the press is still fresh.
          await interact(() => world.drop('a'));
          await settle();
          await interact(() => clock.advance(2_000));
          await settle();
          expect([shown(), dialogs()]).toEqual(waiting ? ['b', 1] : [null, 0]);
        } finally {
          await mounted.unmount();
        }
      },
    );

    // The password's card among them: no kind but the one that asks for it is kept, whatever was pressed in it.
    it.each(['refused, and the card does not say so', 'only a choice', 'still on its way'])(
      'a card of any other kind, answered on another device after a press here (%s): the window closes',
      async how => {
        const { say, patch } = answering(false);
        const { staysForAnswer: _, ...other } = patch;
        const world = rig([card('a', other)]);
        const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
        try {
          await settle();
          await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
          await settle();
          await click(document.body.querySelector(how === 'only a choice' ? '[data-fake-choice]' : '[data-fake-send]'));
          if (how.startsWith('refused')) await interact(() => say.refused());
          await interact(() => world.drop('a'));
          await settle();
          expect(dialogs()).toBe(0);
        } finally {
          await mounted.unmount();
        }
      },
    );

    it('answered on another device while the answer from here is on its way, which is then refused: the card goes', async () => {
      const { say, patch } = answering();
      const world = rig([card('a', patch)]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await click(document.body.querySelector('[data-fake-send]'));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(20_000));
        expect(shown()).toBe('a');
        await interact(() => say.refused());
        await settle();
        await interact(() => clock.advance(2_000));
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        await mounted.unmount();
      }
    });

    it.each([
      ['works', false],
      ['stands greyed', true],
    ] as const)(
      'the only card, answered here and dropped before its answer while its button %s, stays, says what came of it, and then leaves by itself',
      async (_, greyed) => {
        const { say, patch } = answering(true, greyed);
        const world = rig([card('a', { ...patch, leaveAfterMs: 4_000 })]);
        const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
        try {
          await settle();
          await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
          await settle();
          await click(document.body.querySelector('[data-fake-send]'));
          await interact(() => world.drop('a'));
          await settle();
          expect([shown(), document.body.querySelector('[data-requests-elsewhere]')]).toEqual(['a', null]);
          await interact(() => say.done());
          await settle();
          await interact(() => clock.advance(3_000));
          expect(shown()).toBe('a');
          await interact(() => clock.advance(2_000));
          await settle();
          expect(dialogs()).toBe(0);
        } finally {
          await mounted.unmount();
        }
      },
    );

    it('closes the window when the card was answered elsewhere and none else waits', async () => {
      const world = rig([card('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(6_000));
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        await mounted.unmount();
      }
    });

    it('opens nothing by itself for a request raised after the list dropped the only open card, before its answer', async () => {
      const world = rig([card('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        // The person pressed an answer here: it is on its way from here.
        await click(document.body.querySelector('[data-fake-press]'));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => world.raise(card('b')));
        await settle();
        await interact(() => clock.advance(8_000));
        await settle();
        expect(document.body.querySelector('[data-fake-card="b"]')).toBeNull();
      } finally {
        await mounted.unmount();
      }
    });

    it('does not put another card in the place of one its ferret withdrew while the person types', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        // The person pressed an answer here: it is on its way from here.
        await click(document.body.querySelector('[data-fake-press]'));
        await interact(() => world.drop('a'));
        await settle();
        await interact(() => clock.advance(8_000));
        await settle();
        expect(shown()).toBe('a');
        expect(document.body.querySelector('[data-fake-card="b"]')).toBeNull();
        // The person closes it: nothing opens by itself after it.
        await click(notNow());
        await settle();
        expect(dialogs()).toBe(0);
      } finally {
        await mounted.unmount();
      }
    });

    it('opens no window by itself for a request that waits after a Send in the window, and opens it for the person’s own press', async () => {
      const world = rig([card('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
        await settle();
        expect(shown()).toBe('a');
        await interact(() => must(document.body.querySelector<HTMLElement>('[data-fake-done]'), 'Send').click());
        await settle();
        await interact(() => world.raise(card('b')));
        await settle();
        await interact(() => clock.advance(8_000));
        // The window says what happened to the first and shows nothing of the second.
        expect(shown()).toBe('a');
        // The person's own press (Next) opens the second.
        await interact(() => must(document.body.querySelector<HTMLElement>('[data-requests-next]'), 'Next').click());
        await settle();
        expect(shown()).toBe('b');
      } finally {
        await mounted.unmount();
      }
    });

    it('opens the other ask at once when the owner presses for it (openRequest, a tap)', async () => {
      const world = rig([card('a'), card('b')]);
      const release = holdRequestOnScreen('m', 'A1');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        expect(dialogs()).toBe(0);
        await interact(() => openRequest({ daemon: 'm', ask: 'A2' }));
        await settle();
        expect(shown()).toBe('b');
      } finally {
        release();
        await mounted.unmount();
      }
    });

    it('lets a window that is already open stay when the page then starts to draw another ask', async () => {
      const world = rig([card('a'), card('b')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      let release: (() => void) | undefined;
      try {
        await settle();
        await openBar();
        const up = shown();
        expect(up).not.toBeNull();
        const other = up === 'a' ? 'A2' : 'A1';
        release = holdRequestOnScreen('m', other);
        await settle();
        expect(shown()).toBe(up);
      } finally {
        release?.();
        await mounted.unmount();
      }
    });

    it('opens the next ask when the owner presses Next, though a page draws another', async () => {
      const world = rig([card('a'), card('b'), card('c')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      let release: (() => void) | undefined;
      try {
        await settle();
        await openBar();
        const up = shown();
        const others = ['a', 'b', 'c'].filter(key => key !== up);
        // The page draws one of the two that wait; the window keeps the one it shows.
        release = holdRequestOnScreen('m', others[0] === 'a' ? 'A1' : others[0] === 'b' ? 'A2' : 'A3');
        await settle();
        expect(shown()).toBe(up);
        await click(document.body.querySelector('[data-fake-done]'));
        await click(document.body.querySelector('[data-requests-next]'));
        await settle();
        expect(shown()).toBe(others[1] ?? null);
      } finally {
        release?.();
        await mounted.unmount();
      }
    });
  });

  it('opens the tapped card even when the tap came before the app was ready', async () => {
    await interact(() => tappedAsks.want('m', 'A1'));
    const world = rig([card('a'), code('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('ignores a tap that names a card this machine does not hold, and another machine’s tap', async () => {
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      await interact(() => tappedAsks.want('m', 'A99'));
      await settle();
      expect(shown()).toBe('a');
      await interact(() => tappedAsks.want('other', 'A1'));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      tappedAsks.take('other');
      await mounted.unmount();
    }
  });

  it('observes a stale card the moment it opens and reads again, and a fresh one is left alone', async () => {
    setSystemTime(new Date(NOW));
    const observed: string[] = [];
    const observe = (key: string) => () => {
      observed.push(key);
      return Promise.resolve();
    };
    const world = rig([
      card('a', { raisedAt: ago(STALE_MS + 5_000), staleAfterMs: STALE_MS, observe: observe('a') }),
      card('b', { raisedAt: ago(STALE_MS * 2), staleAfterMs: STALE_MS * 9, observe: observe('b') }),
    ]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      // The oldest (b, fresh by its own age) is shown first: nothing is observed.
      expect(shown()).toBe('b');
      expect(observed).toEqual([]);
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      expect(shown()).toBe('a');
      expect(observed).toEqual(['a']);
      // Observed first, then read again (no poll tick has passed: the clock is pinned).
      expect(world.state.lists).toBeGreaterThanOrEqual(3);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps the card as it was when the machine cannot look again', async () => {
    setSystemTime(new Date(NOW));
    const world = rig([
      card('a', {
        raisedAt: ago(STALE_MS + 5_000),
        staleAfterMs: STALE_MS,
        observe: () => Promise.reject(new Error('the machine could not look')),
      }),
    ]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('shows nothing, and does not throw, from a machine that cannot be read', async () => {
    const down = rig([card('a')]);
    down.state.fail = true;
    const mounted = await mount(<Machine daemon="m" kind={down.kind} />);
    try {
      await settle();
      expect(shown()).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('"Not now" closes it for every card waiting, and a card raised later still comes up', async () => {
    const world = rig([card('a'), code('c', { raisedAt: ago(9_000) })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      await click(notNow());
      await settle();
      expect(shown()).toBeNull();
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
      await interact(() => world.raise(code('d')));
      await settle();
      // Raised later: the bar says so, and the window opens for the person's press only.
      expect(shown()).toBeNull();
      await openBar();
      expect(shown()).toBe('c');
    } finally {
      await mounted.unmount();
    }
  });

  it('draws nothing from a read that finishes after the modal is gone', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const kind: RequestKind = { list: async () => (await held, [card('a')]) };
    const mounted = await mount(<Machine daemon="m" kind={kind} />);
    await mounted.unmount();
    release?.();
    await settle();
    expect(shown()).toBeNull();
  });
});

describe('the quiet bar and what was put off', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });
  afterEach(() => {
    window.sessionStorage.clear();
  });

  it('stands once for three waiting requests, with one Open and one Put away, and opens no window', async () => {
    const world = rig([card('a'), card('b'), card('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(document.body.querySelectorAll('[data-requests-bar]')).toHaveLength(1);
      expect(bar()?.textContent).toContain('3 requests wait for you');
      expect(bar()?.getAttribute('role')).toBe('status');
      expect(dialogs()).toBe(0);
      await openBar();
      expect(dialogs()).toBe(1);
      expect(bar()).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('names one request by its words alone, without the ask’s number', async () => {
    const world = rig([card('a', { title: '^A237 · Christine needs a password' })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(bar()?.textContent).toContain('Christine needs a password');
      expect(bar()?.textContent).not.toContain('A237');
    } finally {
      await mounted.unmount();
    }
  });

  it('reads again when the computer comes back after a gap, so an announcement missed meanwhile still shows its bar', async () => {
    let held: RequestCard[] = [];
    const kind: RequestKind = { list: async () => held, subscribe: () => () => undefined };
    const mounted = await mount(<Machine daemon="m" kind={kind} />);
    try {
      await settle();
      expect(bar()).toBeNull();
      // The request is raised while the line is down: nothing announces it to this page, and nothing reads by itself.
      held = [card('a')];
      await settle();
      expect(bar()).toBeNull();
      // Back on line (the tab is shown again): the page reads again and the bar stands.
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      for (const start = Date.now(); Date.now() === start; ) {} // let the clock tick: the back-on-line moment is later than the opening
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      expect(bar()?.textContent).toContain('Card a');
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
      await mounted.unmount();
    }
  });

  it('keeps a closed request closed after a reload, and a request raised later brings the bar back', async () => {
    const world = rig([card('a')]);
    let mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      await click(notNow());
      await settle();
      expect(shown()).toBeNull();
      await mounted.unmount();
      // A reload: the host is mounted again, and the window opens nothing by itself.
      mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      await settle();
      expect(dialogs()).toBe(0);
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
      // Only ids are kept.
      const kept = JSON.stringify(Object.fromEntries(Object.entries(window.sessionStorage)));
      expect(kept).not.toContain('Card a');
      // It is the person's press that opens it.
      await openBar();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('puts the bar away for good in this tab, keeps the others, and forgets it when the request is settled', async () => {
    const world = rig([card('a')]);
    let mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await click(document.body.querySelector('[data-requests-bar-away]'));
      await settle();
      expect(bar()).toBeNull();
      await mounted.unmount();
      mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      await settle();
      expect(bar()).toBeNull();
      // A new request brings the bar back.
      await interact(() => world.raise(card('b')));
      await settle();
      expect(bar()?.textContent).toContain('Card b');
      // The put-away one is settled: what was kept for it is forgotten.
      await interact(() => world.drop('a'));
      await settle();
      expect(window.sessionStorage.getItem('fy.requests.closed.bar.m')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('opens exactly the request the line names, not an older one that was put away', async () => {
    const world = rig([code('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await click(document.body.querySelector('[data-requests-bar-away]'));
      await settle();
      expect(bar()).toBeNull();
      await interact(() => world.raise(card('b')));
      await settle();
      expect(bar()?.textContent).toContain('Card b');
      await openBar();
      expect(shown()).toBe('b');
    } finally {
      await mounted.unmount();
    }
  });

  it('opens no window by itself when a request the person opened comes back from a page', async () => {
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('a');
      // A page begins to draw the same request: the window leaves it to the page.
      const release = holdRequestOnScreen('m', 'A1');
      await settle();
      expect(dialogs()).toBe(0);
      // The person leaves that page without answering: nobody pressed, so no window; the bar says it waits.
      release();
      await settle();
      expect(dialogs()).toBe(0);
      expect(bar()?.textContent).toContain('Card a');
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps what was put away for a kind that has not registered yet, until it has listed', async () => {
    window.sessionStorage.setItem('fy.requests.closed.bar.m', JSON.stringify(['v']));
    const early = rig([]);
    const late = rig([card('v')]);
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="early" kind={early.kind} />
      </>,
    );
    try {
      await settle();
      // The early kind has listed and holds nothing: the late kind's id is not forgotten.
      expect(window.sessionStorage.getItem('fy.requests.closed.bar.m')).toContain('v');
      await mounted.render(
        <>
          <RequestsHost client={{} as never} daemon="m" />
          <Registrar daemon="m" id="early" kind={early.kind} />
          <Registrar daemon="m" id="late" kind={late.kind} />
        </>,
      );
      await settle();
      expect(bar()).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('opens no window on reading a request that waits on another page, after a page change', async () => {
    const world = rig([card('a'), card('b')]);
    const release = holdRequestOnScreen('m', 'A9');
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      release();
      await settle();
      expect(dialogs()).toBe(0);
      expect(bar()?.textContent).toContain('2 requests wait for you');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the modal’s rules', () => {
  it('is one queue: the oldest first whatever a card is about, one with no readable age last, and no card past pending', () => {
    const list = [
      card('a', { raisedAt: ago(1_000) }),
      code('b', { raisedAt: ago(50_000) }),
      code('c', { raisedAt: ago(30_000) }),
      card('d', { raisedAt: ago(9_000) }),
      card('e', { raisedAt: ago(90_000), pending: false }),
      card('g', { raisedAt: '' }),
      card('f', { raisedAt: '' }),
    ];
    expect(orderCards(list).map(each => each.key)).toEqual(['b', 'c', 'd', 'a', 'f', 'g']);
  });

  it('names the waiting card that runs out first, and says how long it has left until it is over', () => {
    const list = [
      card('a'),
      code('b', { runsOutAt: ago(-240_000) }),
      code('c', { runsOutAt: ago(-50_000) }),
      code('d', { runsOutAt: ago(1) }),
      code('e', { runsOutAt: 'no instant' }),
    ];
    expect(runsOutNext(list, NOW)?.key).toBe('c');
    expect(runsOutNext([card('a')], NOW)).toBeUndefined();
    expect(list.map(each => leftWords(each.runsOutAt, NOW))).toEqual([
      undefined,
      '4 min',
      '50 s',
      undefined,
      undefined,
    ]);
  });

  it('calls a card stale after its own age, and never one that names none', () => {
    expect(isStale(card('a', { raisedAt: ago(STALE_MS - 1), staleAfterMs: STALE_MS }), NOW)).toBe(false);
    expect(isStale(card('a', { raisedAt: ago(STALE_MS + 1), staleAfterMs: STALE_MS }), NOW)).toBe(true);
    expect(isStale(card('a', { raisedAt: ago(STALE_MS * 9) }), NOW)).toBe(false);
  });

  it('reads only a well-formed ask from a routed address', () => {
    expect(askFromUrl('//[')).toBeUndefined();
    expect(askFromUrl('/d/m/ferrets/f/chat?ask=A3')).toBe('A3');
    expect(askFromUrl('/d/m/ferrets/f/chat?ask=%3Cscript%3E')).toBeUndefined();
    expect(askFromUrl('/d/m/ferrets/f/chat')).toBeUndefined();
    expect(askFromUrl('/d/m/ferrets/f/chat?ask=A0')).toBeUndefined();
  });

  it('keeps the card on screen while it is listed or settled, but a tap overrides it', () => {
    const one = card('a');
    const two = code('b');
    const base = { dismissed: new Set<string>(), pinnedAsk: undefined, settled: false };
    expect(chooseCard({ ...base, cards: [one, two], currentKey: 'a' })).toBe('a');
    expect(chooseCard({ ...base, cards: [two], currentKey: 'a', settled: true })).toBe('a');
    expect(chooseCard({ ...base, cards: [two], currentKey: 'a' })).toBe('b');
    expect(chooseCard({ ...base, cards: [one, two], currentKey: 'b', pinnedAsk: 'A1' })).toBe('a');
    // A card with no ask of its own is named by its key.
    const { ask: _none, ...nameless } = card('config-held:usage.yaml@e3');
    expect(chooseCard({ ...base, cards: [nameless, one], currentKey: 'a', pinnedAsk: nameless.key })).toBe(
      nameless.key,
    );
    expect(chooseCard({ ...base, cards: [one], currentKey: undefined, dismissed: new Set(['a']) })).toBeUndefined();
    // One this device may not answer is never the next one, and holds none back; whoever asks for it sees it.
    const elsewhere = { ...two, notHere: true as const };
    expect(chooseCard({ ...base, cards: [elsewhere], currentKey: undefined })).toBeUndefined();
    expect(chooseCard({ ...base, cards: [elsewhere, one], currentKey: undefined })).toBe('a');
    expect(chooseCard({ ...base, cards: [elsewhere, one], currentKey: 'a', pinnedAsk: elsewhere.ask })).toBe('b');
  });
});

describe('Asks’ shell hooks', () => {
  it('gives the shell the modal as a background view and hears a tap that names an ask', async () => {
    const { default: half } = await import('../../../app/index.ts');
    expect(Object.keys(half.shell.background ?? {})).toEqual(['requests']);
    const context = { daemon: 'm', client: {} as never };
    await half.shell.notificationOpened?.(context, { url: '/d/m/ferrets/f/chat?ask=A12' });
    expect(tappedAsks.take('m')).toBe('A12');
    // A tap with no ask (or a bad one) asks for nothing.
    await half.shell.notificationOpened?.(context, { url: '/d/m/ferrets/f/chat' });
    await half.shell.notificationOpened?.(context, { url: '/d/m/ferrets/f/chat?ask=nope' });
    expect(tappedAsks.take('m')).toBeUndefined();
  });
});

describe('one modal at a time, app-wide', () => {
  it('shows one machine’s modal, then the next once it closes, and gives the focus back each time', async () => {
    const first = rig([card('a')]);
    const second = rig([code('c')]);
    const page = await mount(
      <button data-opener="" type="button">
        opener
      </button>,
    );
    const opener = document.body.querySelector<HTMLButtonElement>('[data-opener]');
    opener?.focus();
    const mounted = await mount(
      <>
        <Machine daemon="m1" kind={first.kind} />
        <Machine daemon="m2" kind={second.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      // Both lists resolved together: ONE dialog, and nothing in it is inert (each dialog used to mark the other inert).
      expect(dialogs()).toBe(1);
      expect(document.body.querySelectorAll('[data-requests-modal]')).toHaveLength(1);
      expect(document.body.querySelector('[role="dialog"]')?.closest('[inert]')).toBeNull();
      const firstShown = shown();

      await click(notNow());
      await settle();
      // The other machine's card waits in its own bar until the person presses for it (the last bar is that machine's).
      await interact(() =>
        [...document.body.querySelectorAll<HTMLElement>('[data-requests-bar-open]')].at(-1)?.click(),
      );
      await settle();
      expect(dialogs()).toBe(1);
      expect(shown()).not.toBe(firstShown);
      expect(shown()).not.toBeNull();
      expect(document.body.querySelector('[role="dialog"]')?.closest('[inert]')).toBeNull();

      await click(notNow());
      await settle();
      expect(dialogs()).toBe(0);
      expect(document.body.querySelectorAll('[inert]')).toHaveLength(0);
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
      expect(document.activeElement).toBe(opener);
    } finally {
      await mounted.unmount();
      await page.unmount();
    }
  });
});

describe('an app opened cold by a notification tap', () => {
  it('opens the card the address names (?ask=A1), not the higher-priority one, and strips the ask', async () => {
    window.history.replaceState(null, '', '/d/m/ferrets/f/chat?ask=A1&keep=1');
    forgetColdAsk();
    const world = rig([card('a'), code('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
      expect(window.location.search).toBe('?keep=1');
    } finally {
      await mounted.unmount();
    }
  });

  it('opens the card a Request’s tap names on the machine’s home (/d/m?ask=A1), not the higher-priority one', async () => {
    window.history.replaceState(null, '', '/d/m?ask=A1');
    forgetColdAsk();
    const world = rig([card('a'), code('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
      expect(window.location.pathname + window.location.search).toBe('/d/m');
    } finally {
      await mounted.unmount();
    }
  });

  it('leaves the address alone on the Agenda’s own page, which opens the item itself: a waiting Request does not take it', async () => {
    for (const page of ['/d/m/agenda', '/d/m/agenda/']) {
      window.history.replaceState(null, '', `${page}?ask=A1`);
      forgetColdAsk();
      const world = rig([card('a'), code('c')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        expect(window.location.pathname + window.location.search).toBe(`${page}?ask=A1`);
        expect(takeColdAsk('m')).toBeUndefined();
      } finally {
        await mounted.unmount();
      }
    }
  });

  it('still opens the Request an address names on every other page, also of a machine that is called agenda', async () => {
    for (const [daemon, page] of [
      ['m', '/d/m/ferrets/f/chat'],
      ['m', '/d/m/asks'],
      ['m', '/d/m/agenda/f/A1'],
      ['agenda', '/d/agenda'],
    ] as const) {
      window.history.replaceState(null, '', `${page}?ask=A1`);
      forgetColdAsk();
      const world = rig([card('a'), code('c')]);
      const mounted = await mount(<Machine daemon={daemon} kind={world.kind} />);
      try {
        await settle();
        expect([page, shown()]).toEqual([page, 'a']);
        expect(window.location.pathname + window.location.search).toBe(page);
      } finally {
        await mounted.unmount();
      }
    }
  });

  it('closes the modal when the Request the tap opened expires, and the next Request takes over', async () => {
    window.history.replaceState(null, '', '/d/m?ask=A1');
    forgetColdAsk();
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
      await interact(() => world.drop('a'));
      await settle();
      expect(shown()).toBeNull();
      expect(dialogs()).toBe(0);
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('hands the ask only to the machine the address names, and only once', async () => {
    window.history.replaceState(null, '', '/d/m/ferrets/f/chat?ask=A1');
    forgetColdAsk();
    const other = rig([code('c')]);
    const named = rig([card('a'), code('d')]);
    const mounted = await mount(
      <>
        <Machine daemon="other" kind={other.kind} />
        <Machine daemon="m" kind={named.kind} />
      </>,
    );
    try {
      await settle();
      expect(window.location.search).toBe('');
      expect(takeColdAsk('m')).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });

  it('opens nothing, and does not throw, when the machine in the address is not readable', () => {
    window.history.replaceState(null, '', '/d/%E0%A4%A/ferrets/f/chat?ask=A1');
    forgetColdAsk();
    expect(takeColdAsk('m')).toBeUndefined();
    expect(window.location.search).toBe('?ask=A1');
  });
});

describe('a locked machine', () => {
  const lockedShell = (locked: readonly string[]) =>
    ({ runtime: { lockedDaemons: () => locked, subscribe: () => () => undefined } }) as never;

  it('says so on the card and points at the Unlock on that machine’s page', async () => {
    const world = rig([card('a')]);
    const mounted = await mount(
      <ShellContext.Provider value={lockedShell(['m'])}>
        <Machine daemon="m" kind={world.kind} />
      </ShellContext.Provider>,
    );
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('a');
      const note = document.body.querySelector('[data-requests-locked]')?.textContent ?? '';
      expect(note).toContain('locked');
      expect(note).toContain('Unlock');
    } finally {
      await mounted.unmount();
    }
  });

  it('says so, with no card to show, when a tap names a card on a machine that cannot be read', async () => {
    // A locked machine's read waits for the unlock: it never answers.
    const world = rig([]);
    world.state.hang = true;
    await interact(() => tappedAsks.want('m', 'A1'));
    const mounted = await mount(
      <ShellContext.Provider value={lockedShell(['m'])}>
        <Machine daemon="m" kind={world.kind} />
      </ShellContext.Provider>,
    );
    try {
      await settle();
      expect(dialogs()).toBe(1);
      expect(document.body.querySelector('[data-requests-locked]')?.textContent).toContain('Unlock');
      expect(shown()).toBeNull();
      await click(notNow());
      await settle();
      expect(dialogs()).toBe(0);
    } finally {
      await mounted.unmount();
    }
  });

  it('says nothing about a lock on a machine that is not locked', async () => {
    const world = rig([card('a')]);
    const mounted = await mount(
      <ShellContext.Provider value={lockedShell(['other'])}>
        <Machine daemon="m" kind={world.kind} />
      </ShellContext.Provider>,
    );
    try {
      await settle();
      expect(document.body.querySelector('[data-requests-locked]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a card that settles late', () => {
  it('does not settle the card that replaced it: the new card keeps its place and its polling', async () => {
    const hooks = new Map<string, { onDone: () => void }>();
    const drawn = (key: string, patch: Partial<RequestCard> = {}): RequestCard =>
      card(key, {
        ...patch,
        render: each => {
          hooks.set(key, each);
          return <div data-fake-card={key} />;
        },
      });
    const world = rig([drawn('a'), drawn('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      expect(shown()).toBe('a');
      // While A's answer is still in the daemon's hands, a tap switches to C.
      await interact(() => tappedAsks.want('m', 'A3'));
      await settle();
      expect(shown()).toBe('c');
      const before = world.state.lists;

      // A's late answer is A's: C still shows, with no Next, and is still being read.
      await interact(() => hooks.get('a')?.onDone());
      await settle();
      expect(shown()).toBe('c');
      expect(document.body.querySelector('[data-requests-next]')).toBeNull();
      expect(world.state.lists).toBeGreaterThan(before);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a card that sends the person to a page', () => {
  it('puts the whole batch off with later(): no window, nothing answered, and the cards stay in the list', async () => {
    const hooks = new Map<string, { onDone: () => void; later?: () => void }>();
    const drawn = (key: string, patch: Partial<RequestCard> = {}): RequestCard =>
      card(key, {
        ...patch,
        render: each => {
          hooks.set(key, each);
          return <div data-fake-card={key} />;
        },
      });
    const world = rig([drawn('a'), drawn('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      expect(shown()).toBe('a');
      // Open on the first card of TWO waiting: the host gives later(), and the window goes with both.
      expect(typeof hooks.get('a')?.later).toBe('function');
      await interact(() => hooks.get('a')?.later?.());
      await settle();
      expect(shown()).toBeNull();
      expect(document.body.querySelector('[data-requests-next]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a kind that registers after the modal has mounted', () => {
  it('keeps a cold tap pending until its kind has registered and listed, and opens that card, not the first in line', async () => {
    window.history.replaceState(null, '', '/d/m/ferrets/f/chat?ask=A1');
    forgetColdAsk();
    // The modal mounts first and sees no kind at all: the empty read must not call the tap answered.
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const world = rig([card('a'), code('c')]);
    try {
      await settle();
      expect(window.location.search).toBe('');
      expect(shown()).toBeNull();
      const vault = await mount(<Registrar daemon="m" id="late" kind={world.kind} />);
      try {
        await settle();
        // The higher-priority code (A3) is NOT what opens: the tapped A1 is.
        expect(shown()).toBe('a');
      } finally {
        await vault.unmount();
      }
    } finally {
      await host.unmount();
    }
  });

  it('shows nothing else while a registered kind has not yet listed the tapped card, then opens it when its kind does', async () => {
    const first = rig([code('c')]);
    const second = rig([card('a')]);
    second.state.delay = 80;
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="one" kind={first.kind} />
        <Registrar daemon="m" id="two" kind={second.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      await interact(() => tappedAsks.want('m', 'A1'));
      await settle();
      // The code stays on screen (never swapped for another card) while the tapped card's own kind is still slow.
      expect(shown()).toBe('c');
      await interact(async () => {
        clock.advance(200);
      });
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('gives a tap up once every registered kind has listed without the card, and the queue order takes over', async () => {
    const world = rig([card('a'), code('c', { raisedAt: ago(9_000) })]);
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const vault = await mount(<Registrar daemon="m" id="v" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      await interact(() => tappedAsks.want('m', 'A99'));
      await settle();
      expect(shown()).toBe('c');
      await click(notNow());
      await settle();
      await interact(() => world.raise(code('d')));
      await settle();
      // The tap was given up: a card raised later waits in the bar, and opens for the press.
      await openBar();
      expect(shown()).toBe('c');
    } finally {
      await vault.unmount();
      await host.unmount();
    }
  });

  it('a Request decided a moment ago elsewhere opens nothing: a late press on "Decide" shows no window', async () => {
    const world = rig([]);
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const vault = await mount(<Registrar daemon="m" id="v" kind={world.kind} />);
    try {
      await settle();
      await interact(() => tappedAsks.want('m', 'A3'));
      await settle();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await vault.unmount();
      await host.unmount();
    }
  });

  it('gives a tap up at the deadline when a kind never answers, and shows the queue order', async () => {
    const before = TAP_WAIT.ms;
    TAP_WAIT.ms = 40;
    const ready = rig([card('a'), code('c', { raisedAt: ago(9_000) })]);
    const stalled = rig([]);
    stalled.state.hang = true;
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const one = await mount(<Registrar daemon="m" id="ready" kind={ready.kind} />);
    const two = await mount(<Registrar daemon="m" id="stalled" kind={stalled.kind} />);
    try {
      await settle();
      await openBar();
      await click(notNow());
      await interact(() => tappedAsks.want('m', 'A99'));
      await settle();
      expect(shown()).toBeNull();
      await interact(async () => {
        clock.advance(120);
      });
      await interact(() => ready.raise(code('d')));
      await settle();
      await openBar();
      expect(shown()).toBe('c');
    } finally {
      TAP_WAIT.ms = before;
      await two.unmount();
      await one.unmount();
      await host.unmount();
    }
  });
});

describe('each kind on its own', () => {
  it('shows a ready kind’s card while a sibling kind never answers', async () => {
    const vault = rig([code('c')]);
    const stalled = rig([card('a')]);
    stalled.state.hang = true;
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="vault" kind={vault.kind} />
        <Registrar daemon="m" id="stalled" kind={stalled.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps what a kind listed earlier when its next read fails, while a sibling still reads fine', async () => {
    const vault = rig([code('c', { raisedAt: ago(9_000) })]);
    const other = rig([card('a')]);
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="vault" kind={vault.kind} />
        <Registrar daemon="m" id="other" kind={other.kind} />
      </>,
    );
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 2');
      // Vault cannot be read now, and the sibling gains a card: the code is still the one in hand, nothing is dropped.
      vault.state.fail = true;
      await interact(() => other.raise(card('b')));
      await settle();
      expect(shown()).toBe('c');
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 3');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the read model, kind by kind (round 2)', () => {
  const wait = (ms: number): Promise<void> =>
    interact(async () => {
      // A read that finishes starts the next one a turn later: the clock moves again after each.
      for (let round = 0; round < 4; round += 1) {
        clock.advance(ms);
        await new Promise(resolve => setImmediate(resolve));
      }
    });

  describe('a read that failed', () => {
    /** The clock moves on by this much, once, and what was asked for then is answered. */
    const pass = async (ms: number): Promise<void> => {
      await interact(() => clock.advance(ms));
      await settle();
    };
    const refusal = (status: number, code: string): Error => Object.assign(new Error('refused'), { status, code });
    const SECONDS = 1_000;

    it('is asked again after some seconds, that kind alone, and the card comes with no step and no news', async () => {
      const busy = rig([card('a')]);
      const other = rig([]);
      busy.state.fail = true;
      const mounted = await mount(
        <>
          <Machine daemon="m" kind={busy.kind} />
          <Registrar daemon="m" id="other" kind={other.kind} />
        </>,
      );
      try {
        await settle();
        const opening = [busy.state.lists, other.state.lists];
        busy.state.fail = false;
        await pass(3 * SECONDS);
        expect(opening).toEqual([1, 1]);
        expect(bar()?.textContent).toContain('Card a');
        // It went well: nothing more is asked.
        await pass(600 * SECONDS);
        expect([busy.state.lists, other.state.lists]).toEqual([2, 1]);
      } finally {
        await mounted.unmount();
      }
    });

    it('is asked again when it was the read of news that failed: the old card stays, and the new one comes', async () => {
      const world = rig([card('a')]);
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        world.state.fail = true;
        await interact(() => world.raise(card('b')));
        await settle();
        const meanwhile = bar()?.textContent;
        world.state.fail = false;
        await pass(3 * SECONDS);
        expect(meanwhile).toContain('Card a');
        expect(bar()?.textContent).toContain('2');
      } finally {
        await mounted.unmount();
      }
    });

    it('is asked less and less often while it goes on, and news begins the gaps anew', async () => {
      const world = rig([]);
      world.state.fail = true;
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        const asked: number[] = [];
        for (const seconds of [3, 9, 1, 30, 60, 299, 1, 300]) {
          await pass(seconds * SECONDS);
          asked.push(world.state.lists);
        }
        expect(asked).toEqual([2, 2, 3, 4, 5, 5, 6, 7]);
        await interact(() => world.raise(card('a')));
        await settle();
        await pass(3 * SECONDS);
        expect(world.state.lists).toBe(9);
      } finally {
        await mounted.unmount();
      }
    });

    it('is not asked again once the kind has left, nor once the window has gone', async () => {
      const left = rig([]);
      const gone = rig([]);
      left.state.fail = true;
      gone.state.fail = true;
      const Page = ({ both }: { readonly both: boolean }) => (
        <>
          <Machine daemon="m" kind={gone.kind} />
          {both ? <Registrar daemon="m" id="left" kind={left.kind} /> : null}
        </>
      );
      const mounted = await mount(<Page both />);
      await settle();
      await mounted.render(<Page both={false} />);
      await pass(3 * SECONDS);
      const afterLeaving = [gone.state.lists, left.state.lists];
      await mounted.unmount();
      await pass(600 * SECONDS);
      expect(afterLeaving).toEqual([2, 1]);
      expect([gone.state.lists, left.state.lists]).toEqual([2, 1]);
    });

    it.each([
      ['a device without the right', refusal(403, 'grant_device_not_granted')],
      ['a computer without the right', refusal(403, 'grant_not_granted')],
      ['a machine that wants the passkey for it', refusal(403, 'grant_step_up_required')],
      ['a machine that wants the unlock', refusal(401, 'unlock_required')],
    ])('is not asked again by the clock for %s', async (_name, reason) => {
      const world = rig([card('a')]);
      world.state.fail = reason;
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        await pass(600 * SECONDS);
        expect(world.state.lists).toBe(1);
      } finally {
        await mounted.unmount();
      }
    });

    it('is asked once more when the machine that wanted the unlock is unlocked', async () => {
      const world = rig([card('a')]);
      world.state.fail = refusal(401, 'unlock_required');
      const shell = (locked: readonly string[]) =>
        ({ runtime: { lockedDaemons: () => locked, subscribe: () => () => undefined } }) as never;
      const Page = ({ locked }: { readonly locked: readonly string[] }) => (
        <ShellContext.Provider value={shell(locked)}>
          <Machine daemon="m" kind={world.kind} />
        </ShellContext.Provider>
      );
      const mounted = await mount(<Page locked={LOCKED} />);
      try {
        await settle();
        world.state.fail = false;
        await mounted.render(<Page locked={NOT_LOCKED} />);
        await settle();
        expect([world.state.lists, bar()?.textContent?.includes('Card a')]).toEqual([2, true]);
      } finally {
        await mounted.unmount();
      }
    });

    it('takes the answer another place got (the person confirmed there), with no ask of its own', async () => {
      const world = rig([card('a')]);
      world.state.fail = refusal(403, 'grant_step_up_required');
      const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
      try {
        await settle();
        world.state.fail = false;
        await interact(async () => void (await listKind(world.kind, { fresh: true })));
        await settle();
        expect([world.state.lists, bar()?.textContent?.includes('Card a')]).toEqual([2, true]);
      } finally {
        await mounted.unmount();
      }
    });
  });

  it('keeps a cold tap pinned while unrelated kinds register and list other cards, then opens the tapped one', async () => {
    window.history.replaceState(null, '', '/d/m/ferrets/f/chat?ask=A1');
    forgetColdAsk();
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const unrelated = rig([code('c')]);
    const target = rig([card('a')]);
    try {
      await settle();
      const first = await mount(<Registrar daemon="m" id="unrelated" kind={unrelated.kind} />);
      try {
        await settle();
        // A kind has listed (A3), but not the tapped A1's kind: nothing opens, least of all A3.
        expect(shown()).toBeNull();
        expect(dialogs()).toBe(0);
        const second = await mount(<Registrar daemon="m" id="target" kind={target.kind} />);
        try {
          await settle();
          expect(shown()).toBe('a');
        } finally {
          await second.unmount();
        }
      } finally {
        await first.unmount();
      }
    } finally {
      await host.unmount();
    }
  });

  it('gives a cold tap up only at its deadline, then shows the queue order', async () => {
    const before = TAP_WAIT.boot;
    TAP_WAIT.boot = 60;
    window.history.replaceState(null, '', '/d/m/ferrets/f/chat?ask=A99');
    forgetColdAsk();
    const world = rig([code('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      // Every registered kind has listed and none had A99, yet the app cannot know the kinds are all registered.
      expect(shown()).toBeNull();
      await wait(150);
      await openBar();
      expect(shown()).toBe('c');
    } finally {
      TAP_WAIT.boot = before;
      await mounted.unmount();
    }
  });

  it('takes a removed kind’s card and the modal seat at once, even when it was the last kind', async () => {
    const world = rig([card('a')]);
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const vault = await mount(<Registrar daemon="m" id="vault" kind={world.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('a');
      expect(dialogs()).toBe(1);
      await vault.unmount();
      await settle();
      expect(shown()).toBeNull();
      expect(document.body.querySelector('[data-requests-modal]')).toBeNull();
      expect(document.documentElement.hasAttribute(REQUESTS_MODAL_ATTRIBUTE)).toBe(false);
    } finally {
      await host.unmount();
    }
  });

  it('drops a removed kind’s cards while a sibling that is still loading holds nothing back', async () => {
    const gone = rig([code('c')]);
    const loading = rig([card('a')]);
    const host = await mount(<RequestsHost client={{} as never} daemon="m" />);
    const one = await mount(<Registrar daemon="m" id="gone" kind={gone.kind} />);
    try {
      await settle();
      await openBar();
      expect(shown()).toBe('c');
      loading.state.hang = true;
      const two = await mount(<Registrar daemon="m" id="loading" kind={loading.kind} />);
      try {
        await one.unmount();
        await settle();
        expect(shown()).toBeNull();
      } finally {
        await two.unmount();
      }
    } finally {
      await host.unmount();
    }
  });

  it('shows a slow kind’s answer while another kind keeps announcing changes', async () => {
    const busy = rig([]);
    const slow = rig([card('a')]);
    slow.state.delay = 40;
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="busy" kind={busy.kind} />
        <Registrar daemon="m" id="slow" kind={slow.kind} />
      </>,
    );
    try {
      // Fifteen changes of the busy kind, 10 ms apart: each used to start a new read of the slow kind too.
      for (let i = 0; i < 15; i += 1) {
        await interact(() => busy.raise(card(String.fromCharCode(98 + i), { pending: false })));
        await wait(10);
        // The slow kind's answer shows while the busy kind is STILL announcing, not only after it goes quiet.
        if (i === 12) {
          await openBar();
          expect(shown()).toBe('a');
        }
      }
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('reads a kind once at a time, and once more when it changed meanwhile', async () => {
    const world = rig([]);
    world.state.delay = 40;
    const mounted = await mount(
      <>
        <RequestsHost client={{} as never} daemon="m" />
        <Registrar daemon="m" id="one" kind={world.kind} />
      </>,
    );
    try {
      // The first read (on registering) is out: five changes arrive during it.
      for (let i = 0; i < 5; i += 1)
        await interact(() => world.raise(card(String.fromCharCode(98 + i), { pending: false })));
      await interact(() => world.raise(card('a')));
      await wait(200);
      expect(world.state.maxActive).toBe(1);
      // The read in flight, then ONE more for every change that came during it: the card raised last is shown.
      expect(world.state.lists).toBe(2);
      await openBar();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a wake-up that comes after the first read found nothing', () => {
  it('shows the request on the second wake-up, with no polling: the ask is announced before the request is held', async () => {
    let held: RequestCard[] = [];
    let wake: (() => void) | undefined;
    const kind: RequestKind = {
      list: async () => held,
      subscribe: listener => {
        wake = listener;
        return () => {
          wake = undefined;
        };
      },
    };
    const mounted = await mount(<Machine daemon="m" kind={kind} />);
    const drawn = (): boolean =>
      document.body.querySelector('[data-requests-modal-card], [data-requests-bar]') !== null;
    try {
      await settle();
      // The announcement: the machine does not hold the request yet, so the read finds a list without it.
      await interact(() => wake?.());
      await settle();
      expect(drawn()).toBe(false);
      // Nothing else reads by itself while nothing is on screen: only the second wake-up, sent once it is held, does.
      held = [card('a')];
      await interact(() => wake?.());
      await settle();
      expect(drawn()).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the window that comes by itself', () => {
  const field = (): HTMLInputElement => {
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    return input;
  };
  const busy = (ms: number): void => {
    const until = Date.now() + ms;
    while (Date.now() < until);
  };
  const inertNow = (): boolean => document.body.querySelector('[data-requests-modal]')?.hasAttribute('inert') === true;

  it('opens at once for a request when nobody is typing, leaves the page live and takes no cursor', async () => {
    POPUP.pauseMs = 0;
    const input = field();
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
      expect(bar()).toBeNull();
      // The cursor stays in the field the person was in, and the page behind is not made inert.
      expect(document.activeElement).toBe(input);
      expect(document.body.querySelector('[data-variant]')?.getAttribute('data-modal')).toBe('false');
      expect([...document.body.children].some(node => node.hasAttribute('inert'))).toBe(false);
    } finally {
      await mounted.unmount();
      input.remove();
    }
  });

  it('comes again for a card the page took and lost at once, and does not come and go without end: the second time it rests far longer', async () => {
    POPUP.pauseMs = 0;
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    const takes = async (ms: number): Promise<void> => {
      setSystemTime(new Date(NOW));
      let release = (): void => undefined;
      await interact(() => {
        release = holdRequestOnScreen('m', 'A1');
      });
      await settle();
      expect([shown(), bar()]).toEqual([null, null]);
      setSystemTime(new Date(NOW + ms));
      await interact(() => release());
      await settle();
    };
    try {
      await settle();
      expect(shown()).toBe('a');
      await takes(5_000);
      expect(shown()).toBe('a');
      const putOff = sessionStorage.length;
      // The first time it rests, with the line in its place, and then the window stands again: the words that came may have pushed the card out of sight for good.
      await takes(20);
      expect(shown()).toBeNull();
      expect(bar()).not.toBeNull();
      await interact(() => clock.advance(3_900));
      await settle();
      expect(shown()).toBeNull();
      await interact(() => clock.advance(200));
      await settle();
      expect(shown()).toBe('a');
      // The second time in a row it rests eight times as long: the two would take it from each other in every frame.
      await takes(20);
      await interact(() => clock.advance(31_000));
      await settle();
      expect(shown()).toBeNull();
      expect(bar()).not.toBeNull();
      expect(sessionStorage.length, 'nothing was put off for good').toBe(putOff);
      // It does not stand in the way of another: that one opens by itself.
      await interact(() => world.raise(card('b')));
      await settle();
      expect(shown()).toBe('b');
      await click(notNow());
      await settle();
      // A press still opens it.
      await openBar();
      expect(['a', 'b']).toContain(shown() ?? 'none');
    } finally {
      await mounted.unmount();
    }
  });

  it('says nothing of a card that rests: another one, answered meanwhile, counts alone and offers no Next', async () => {
    POPUP.pauseMs = 0;
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      setSystemTime(new Date(NOW));
      let release = (): void => undefined;
      await interact(() => {
        release = holdRequestOnScreen('m', 'A1');
      });
      await settle();
      await interact(() => release());
      await settle();
      expect(shown()).toBeNull();
      await interact(() => world.raise(card('b')));
      await settle();
      expect(shown()).toBe('b');
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('');
      // Its rest is over: it is counted again.
      await interact(() => clock.advance(4_100));
      await settle();
      expect(shown()).toBe('b');
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 2');
    } finally {
      await mounted.unmount();
    }
  });

  it('brings the card of the page into view when the page takes what a press on the line had opened, and never one that came by itself', async () => {
    POPUP.pauseMs = 0;
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    let shownAt = 0;
    const takes = async (): Promise<void> => {
      let release = (): void => undefined;
      await interact(() => {
        release = holdRequestOnScreen('m', 'A1', () => {
          shownAt += 1;
        });
      });
      await settle();
      expect(shown()).toBeNull();
      await interact(() => release());
      await settle();
    };
    try {
      await settle();
      expect(shown()).toBe('a');
      await takes();
      expect(shownAt).toBe(0);
      await openBar();
      expect(shown()).toBe('a');
      await takes();
      expect(shownAt).toBe(1);
      expect([shown(), bar() === null]).toEqual([null, false]);
    } finally {
      await mounted.unmount();
    }
  });

  it('waits for a pause in typing, and then opens', async () => {
    POPUP.pauseMs = 40;
    const world = rig([]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await interact(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })));
      await interact(() => world.raise(card('a')));
      await settle();
      expect(shown()).toBeNull();
      // The quiet line says so meanwhile, and nothing covers the page.
      expect(bar()).not.toBeNull();
      busy(60);
      await interact(() => clock.advance(500));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
  });

  it('never comes by itself over a page that must be finished first; a tap opens it there, and it comes when the page is left', async () => {
    POPUP.pauseMs = 0;
    function FirstPasskey() {
      useRequestsWait();
      return <p>Add a passkey</p>;
    }
    const world = rig([card('a')]);
    const page = (pairing: boolean) => (
      <>
        <Machine daemon="m" kind={world.kind} />
        {pairing ? <FirstPasskey /> : null}
      </>
    );
    const mounted = await mount(page(true));
    try {
      await settle();
      expect(shown()).toBeNull();
      expect(bar()).not.toBeNull();
      await mounted.render(page(false));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await mounted.unmount();
    }
    const tapped = await mount(page(true));
    try {
      await settle();
      await interact(() => openRequest({ daemon: 'm', ask: 'A1' }));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await tapped.unmount();
    }
  });

  it('takes no press for half a second after a card is drawn, and the half second starts again for the next card and for a new version', async () => {
    POPUP.pauseMs = 0;
    POPUP.liveAfterMs = 500;
    const world = rig([card('a', { version: 'one' })]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBe('a');
      expect(inertNow()).toBe(true);
      await interact(() => clock.advance(499));
      expect(inertNow()).toBe(true);
      await interact(() => clock.advance(2));
      expect(inertNow()).toBe(false);
      // The same request with another text under the finger is a new card: dead again.
      await interact(() => world.replace('a', card('a', { version: 'two' })));
      await settle();
      expect(inertNow()).toBe(true);
      await interact(() => clock.advance(501));
      expect(inertNow()).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('says that a press on a button of a card that has just come sent nothing', async () => {
    POPUP.pauseMs = 0;
    POPUP.liveAfterMs = 500;
    const world = rig([card('a')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    const said = () => document.body.querySelector('[data-request-too-soon]')?.textContent;
    // Nothing inside an inert part gets the press: it comes to what is around it.
    const pressAt = (x: number) =>
      interact(() =>
        document.body
          .querySelector('[data-requests-modal]')
          ?.parentElement?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: 10 })),
      );
    try {
      await settle();
      const button = document.body.querySelector<HTMLElement>('[data-requests-modal] button');
      if (button === null) throw new Error('the card has no button');
      button.getBoundingClientRect = () =>
        ({ left: 0, right: 90, top: 0, bottom: 44, width: 90, height: 44 }) as DOMRect;
      await pressAt(200);
      expect(said()).toBeUndefined();
      await pressAt(10);
      expect(said()).toBe('Too soon, not sent. Press again.');
    } finally {
      await mounted.unmount();
    }
  });

  it('puts nothing off with the second tap on Next, says so, and puts off with the press after it', async () => {
    POPUP.pauseMs = 0;
    POPUP.liveAfterMs = 500;
    const world = rig([card('a'), card('b')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    const line = () => document.body.querySelector('[data-requests-more]')?.textContent;
    try {
      await settle();
      await interact(() => clock.advance(600));
      await click(document.body.querySelector('[data-fake-done]'));
      await interact(() => clock.advance(600));
      await click(document.body.querySelector('[data-requests-next]'));
      await click(document.body.querySelector('[data-requests-later]'));
      expect([shown(), line()]).toEqual(['b', 'Too soon, nothing was put off. Press again.']);
      await interact(() => clock.advance(600));
      await click(document.body.querySelector('[data-requests-later]'));
      expect(shown()).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('counts "1 of 3", then "2 of 3" after one is passed, and Later puts every waiting card off', async () => {
    POPUP.pauseMs = 0;
    const world = rig([card('a'), card('b'), card('c')]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      const words = (): string => document.body.querySelector('[data-requests-more]')?.textContent ?? '';
      expect(words()).toBe('1 of 3');
      await click(document.body.querySelector('[data-fake-done]'));
      await click(document.body.querySelector('[data-requests-next]'));
      await settle();
      expect(words()).toBe('2 of 3');
      // One answered on another device meanwhile leaves the sum: never "3 of 2".
      await interact(() => world.drop('c'));
      await settle();
      expect(words()).toBe('2 of 2');
      await click(document.body.querySelector('[data-requests-later]'));
      await settle();
      expect(shown()).toBeNull();
      // Later is for all of them and a new card still comes.
      await interact(() => world.raise(card('d')));
      await settle();
      expect(shown()).toBe('d');
    } finally {
      await mounted.unmount();
    }
  });

  it('lets a new request open by itself past an older change the person made on another device, at load and later', async () => {
    POPUP.pauseMs = 0;
    const away = card('a', { own: true, raisedAt: ago(60_000) });
    const atLoad = await mount(<Machine daemon="m" kind={rig([away, card('b')]).kind} />);
    try {
      await settle();
      expect(shown()).toBe('b');
    } finally {
      await atLoad.unmount();
    }
    const world = rig([away]);
    const later = await mount(<Machine daemon="n" kind={world.kind} />);
    try {
      await settle();
      expect(shown()).toBeNull();
      // A press here, long after, does not make that change one of this device.
      await interact(() => window.dispatchEvent(new Event('pointerdown')));
      await interact(() => world.raise(card('b')));
      await settle();
      expect(shown()).toBe('b');
      // Named by a press on a row, it opens like any other.
      await interact(() => openRequest({ daemon: 'n', ask: 'A1' }));
      await settle();
      expect(shown()).toBe('a');
    } finally {
      await later.unmount();
    }
  });

  it('puts a change made here behind an older request that waits: the older one opens first', async () => {
    POPUP.pauseMs = 0;
    const world = rig([]);
    const mounted = await mount(<Machine daemon="m" kind={world.kind} />);
    try {
      await settle();
      await interact(() => window.dispatchEvent(new Event('pointerdown')));
      await interact(() => {
        world.raise(card('b', { raisedAt: ago(60_000) }));
        world.raise(card('a', { own: true }));
      });
      await settle();
      expect(shown()).toBe('b');
      expect(document.body.querySelector('[data-requests-more]')?.textContent).toBe('1 of 2');
    } finally {
      await mounted.unmount();
    }
  });

  it('opens a person’s own change only where they pressed: nowhere else, not even as a line', async () => {
    POPUP.pauseMs = 0;
    const away = rig([card('a', { own: true })]);
    const there = await mount(<Machine daemon="m" kind={away.kind} />);
    try {
      await settle();
      expect(shown()).toBeNull();
      expect(bar()).toBeNull();
    } finally {
      await there.unmount();
    }
    // On the device where they pressed a moment ago, it is at once in front of them.
    const here = rig([]);
    const mounted = await mount(<Machine daemon="m" kind={here.kind} />);
    try {
      await settle();
      await interact(() => window.dispatchEvent(new Event('pointerdown')));
      await interact(() => here.raise(card('b', { own: true })));
      await settle();
      expect(shown()).toBe('b');
    } finally {
      await mounted.unmount();
    }
  });
});
