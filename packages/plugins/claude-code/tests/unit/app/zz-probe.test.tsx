/**
 * A YES STANDS ONLY AFTER SIGHT, in Claude's own permission panel: a command stands there, the panel comes by itself in the chat of its ferret, and the Allow
 * answers appear only when the command's FIRST LINE and its END each stood in sight there (awake, nothing lying over it, pictures loaded). Until then
 * "See the request" stands in the place of the yes and leads to the first line. No always stands. A short command whole in sight wakes as it always did.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
const realScroll = Element.prototype.scrollIntoView;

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
  Element.prototype.scrollIntoView = realScroll;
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


describe('PROBE', () => {
  it('A', async () => {
    calls.length = 0;
    const view = await open(panel('ls'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1500);
    const allow = must(yes(view.container), 'Allow');
    await interact(() => allow.click());
    await wait(50);
    console.log('PROBE A answered=' + String(answered()) + ' said=' + String(view.container.querySelector('[data-press-said]')?.textContent));
  });
  it('B', async () => {
    calls.length = 0;
    const view = await open(panel('ls'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1500);
    const allow = must(yes(view.container), 'Allow');
    await interact(() => allow.click());
    await wait(50);
    console.log('PROBE B answered=' + String(answered()) + ' said=' + String(view.container.querySelector('[data-press-said]')?.textContent));
  });
  it('C', async () => {
    calls.length = 0;
    const view = await open(panel('ls'));
    await interact(() => sees('first'));
    await interact(() => sees('end'));
    await wait(1500);
    const allow = must(yes(view.container), 'Allow');
    await interact(() => allow.click());
    await wait(50);
    console.log('PROBE C answered=' + String(answered()) + ' said=' + String(view.container.querySelector('[data-press-said]')?.textContent));
  });
});
