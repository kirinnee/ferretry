/**
 * A YES STANDS ONLY AFTER SIGHT, in Claude's own permission panel: a command stands there, the panel comes by itself in the chat of its ferret, and the Allow
 * answers appear only when the command's FIRST LINE and its END each stood in sight there (awake, nothing lying over it, pictures loaded). Until then
 * "See the request" stands in the place of the yes and leads to the first line. No always stands. A short command whole in sight wakes as it always did.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { SurePresses, STOOD_STILL, forgetStoodPress } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  pressKey,
} from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { PermissionCard } from '../../../app/views/prompt-cards.tsx';
import type { PermissionRequest } from '../../../contract/index.ts';
import { type Call, scripted } from '../../fixtures/onboarding/harness.ts';

ensureDom();

const ID = '0123456789abcdef';
const LONG = [
  'cd /work/example && git status',
  'echo one',
  'echo two',
  'echo three',
  'rm -rf ./build && ./scripts/build.sh --all',
].join('\n');
const request = (what: string, id = ID): PermissionRequest => ({
  id,
  harness: 'claude-code',
  tool: 'Bash',
  action: 'run',
  what,
  question: 'Allow?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'No', kind: 'deny' },
  ],
  selected: 1,
});

let clock: ManualClock;
let mounted: Mounted | undefined;
/** Which marked part of the card is in sight now: the words say which part, so a row can show one and not the other. */
type Part = 'first' | 'end';
let sights: ((part: Part, inSight: boolean) => void)[] = [];
let scrolled: string[] = [];
const realObserver = globalThis.IntersectionObserver;
let putScrollBack: (() => void) | undefined;

const fakeObserver = class {
  #part: Part | undefined;
  #off = false;
  constructor(tell: (seen: readonly unknown[]) => void) {
    sights.push((part, inSight) => {
      if (this.#off || this.#part !== part) return;
      tell([
        {
          isIntersecting: inSight,
          intersectionRatio: inSight ? 1 : 0,
          intersectionRect: { height: inSight ? 20 : 0 },
          rootBounds: { height: 800 },
        },
      ]);
    });
  }
  observe(element: Element): void {
    this.#part = element.hasAttribute('data-permission-first')
      ? 'first'
      : element.hasAttribute('data-permission-end')
        ? 'end'
        : undefined;
  }
  disconnect(): void {
    this.#off = true;
  }
};

const sees = (part: Part, inSight = true): void => {
  for (const tell of sights) tell(part, inSight);
};
const wait = (ms: number): Promise<void> =>
  interact(async () => {
    for (let spent = 0; spent < ms; spent += 1) {
      clock.advance(1);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

beforeEach(() => {
  clock = installManualClock();
  sights = [];
  scrolled = [];
  STOOD_STILL.ms = 500;
  forgetStoodPress();
  globalThis.IntersectionObserver = fakeObserver as unknown as typeof IntersectionObserver;
  putScrollBack = rememberOwn(Element.prototype, 'scrollIntoView');
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
    scrolled.push(
      this.hasAttribute('data-permission-first') ? 'first' : (this.getAttribute('data-test-name') ?? 'other'),
    );
  };
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  globalThis.IntersectionObserver = realObserver;
  putScrollBack?.();
  putScrollBack = undefined;
  clock.restore();
});

const calls: Call[] = [];
const client = () =>
  scripted({ 'POST /v1/ferrets/:ferretId/permission': () => Promise.resolve({ requestId: ID, cleared: true }) }, calls);
const panel = (what: string, id = ID): ReactElement => (
  <SurePresses>
    <PermissionCard agentName="Sam" client={client()} ferret="f1" key={id} request={request(what, id)} />
  </SurePresses>
);
const open = async (node: ReactElement): Promise<Mounted> => {
  mounted = await mount(node);
  return mounted;
};
const yes = (root: ParentNode): HTMLButtonElement | null => root.querySelector('[data-permission-option="1"]');
const no = (root: ParentNode): HTMLButtonElement | null => root.querySelector('[data-permission-option="2"]');
const look = (root: ParentNode): HTMLButtonElement | null => root.querySelector('[data-request-look]');
const answered = (): number => calls.filter(call => JSON.stringify(call).includes('permission')).length;

describe('permission panel: no Allow until the first line and the end each stood in sight', () => {
  it('a long command out of sight has no Allow and says "See the request" in its place; No stands', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    expect(yes(view.container)).toBeNull();
    expect(look(view.container)?.textContent).toBe('See the request');
    expect(no(view.container)).not.toBeNull();
  });

  it('only the first line in sight is not enough', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await wait(1_500);
    expect(yes(view.container)).toBeNull();
    expect(look(view.container)).not.toBeNull();
  });

  it('only the end in sight is not enough either (a chat that rolls to its newest card shows the end alone)', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('end'));
    await wait(1_500);
    expect(yes(view.container)).toBeNull();
    expect(look(view.container)).not.toBeNull();
  });

  it('both seen, each after its own moment, bring the Allow; it counts after the half second and not before', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await wait(700);
    await interact(() => sees('first', false));
    await interact(() => sees('end'));
    await wait(1_300);
    const allow = must(yes(view.container), 'Allow');
    expect(look(view.container)).toBeNull();
    // It was drawn a moment ago: a press now came too soon, and the next one rests a second after it.
    await interact(() => allow.click());
    expect(answered()).toBe(0);
    await wait(1_100);
    await interact(() => allow.click());
    await wait(50);
    expect(answered()).toBe(1);
  });

  it('a blink in sight is not a sight', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await wait(150);
    await interact(() => sees('first', false));
    await interact(() => sees('end'));
    await wait(150);
    await interact(() => sees('end', false));
    await wait(1_500);
    expect(yes(view.container)).toBeNull();
  });

  it('"See the request" leads to the first line and never rolls back', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => must(look(view.container), 'See the request').click());
    expect(scrolled).toEqual(['first']);
    expect(yes(view.container)).toBeNull();
  });

  it('the No answers at once, with nothing seen', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await wait(100);
    await interact(() => must(no(view.container), 'No').click());
    await wait(50);
    expect(answered()).toBe(1);
  });

  it('the Allow can be reached by the keyboard once it stands', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1_000);
    const allow = must(yes(view.container), 'Allow');
    allow.focus();
    // A person presses, sees nothing yet, and presses again after a calm moment: one answer goes, however the first one was met.
    for (const rest of [0, 1_300]) {
      await wait(rest);
      await interact(() => {
        pressKey(allow, 'Enter');
        allow.click();
      });
    }
    await wait(50);
    expect(answered()).toBe(1);
  });

  it('a short command whole in sight wakes as before: its Allow stands and counts after the half second', async () => {
    calls.length = 0;
    const view = await open(panel('ls'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1_000);
    expect(look(view.container)).toBeNull();
    // A person presses, sees nothing yet, and presses again after a calm moment: one answer goes, however the first one was met.
    for (const rest of [0, 1_300]) {
      await wait(rest);
      await interact(() => yes(view.container)?.click());
    }
    await wait(50);
    expect(answered()).toBe(1);
  });
});

describe('permission panel: a changed text begins anew, the same text read in again does not', () => {
  it('another command takes the Allow away until it was seen anew', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(900);
    expect(yes(view.container)).not.toBeNull();
    await view.render(panel(`${LONG}\nrm -rf /tmp/other`, 'fedcba9876543210'));
    expect(yes(view.container)).toBeNull();
    expect(look(view.container)).not.toBeNull();
  });

  it('presses every 300, 500 and 900 ms across a change count none', async () => {
    for (const every of [300, 500, 900]) {
      calls.length = 0;
      const view = await open(panel(LONG));
      await interact(() => sees('first'));
      await interact(() => sees('end'));
      await wait(900);
      await view.render(panel(`${LONG}\nrm -rf /tmp/other`, 'fedcba9876543210'));
      for (let press = 0; press < 6; press += 1) {
        await wait(every);
        const allow = yes(view.container);
        if (allow !== null) await interact(() => allow.click());
      }
      expect(answered()).toBe(0);
      await mounted?.unmount();
      mounted = undefined;
      sights = [];
    }
  });

  it('the same text drawn again (read in again) keeps what was seen', async () => {
    calls.length = 0;
    const view = await open(panel(LONG));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(900);
    await view.render(panel(LONG));
    expect(yes(view.container)).not.toBeNull();
  });

  it('a press that came too soon starts the rest anew: the next one counts only a second after it', async () => {
    calls.length = 0;
    const view = await open(panel('ls'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1_500);
    // Pressed too soon (a press every 300 ms keeps starting the rest anew): none counts.
    await interact(() => yes(view.container)?.click());
    await wait(300);
    await interact(() => yes(view.container)?.click());
    await wait(300);
    await interact(() => yes(view.container)?.click());
    expect(answered()).toBe(0);
  });
});
