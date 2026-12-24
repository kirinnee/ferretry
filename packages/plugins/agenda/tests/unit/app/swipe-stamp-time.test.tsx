/** The time a Later stamp shows is worked out when the drag STARTS, not when the card was drawn (what is sent is unchanged). */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { SwipeCard } from '../../../app/features/deck/swipe-card.tsx';
import { mountShell, spin } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const touch = (type: string, x: number, y: number): Event =>
  Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    pointerType: 'touch',
    pointerId: 1,
    clientX: x,
    clientY: y,
    isPrimary: true,
    button: 0,
  });

describe('the stamp of a swipe', () => {
  it('is asked for the time the drag began, so a card left open for a while shows a fresh time', async () => {
    const asked: Date[] = [];
    mounted = await mountShell(
      <SwipeCard
        canRight={true}
        capture={() => 'held'}
        disabled={false}
        onCommit={() => {}}
        onRefuse={() => {}}
        reduced={false}
        says={(direction, at) => {
          asked.push(at);
          return `${direction} ${at.getTime()}`;
        }}
      >
        <p>card</p>
      </SwipeCard>,
    );
    await spin();
    const stage = mounted.container.querySelector<HTMLElement>('[data-deck-stage]');
    if (stage === null) throw new Error('no stage');
    const before = Date.now();
    await new Promise(resolve => setTimeout(resolve, 30));
    await interact(() => {
      stage.dispatchEvent(touch('pointerdown', 100, 200));
    });
    await interact(() => {
      stage.dispatchEvent(touch('pointermove', 160, 200));
    });
    expect(asked.length).toBeGreaterThan(0);
    const started = asked[0]?.getTime() ?? 0;
    expect(started).toBeGreaterThanOrEqual(before + 25);
    expect(new Set(asked.map(each => each.getTime())).size).toBe(1);
  });
});
