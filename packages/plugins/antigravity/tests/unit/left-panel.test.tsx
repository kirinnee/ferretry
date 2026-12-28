import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, panelsInSlot } from '@ferretry/app/testing';
import { AntigravityLeftPanel } from '../../app/features/left-panel.tsx';
import { type AntigravityLeft, MACHINE_LEFT } from '../../contract/index.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const NOW = Date.parse('2026-12-28T10:00:00.000Z');
const left = (week: number, at: number): AntigravityLeft => ({
  last: {
    at,
    groups: [
      {
        name: 'Garden Models',
        windows: [
          { window: 'weekly', name: 'Weekly', left: week, resetAt: NOW + 3 * 86_400_000 },
          { window: '5h', name: 'Five', left: 0.25, resetAt: NOW + 40 * 60_000 },
        ],
      },
    ],
  },
});

/** A daemon whose two answers come when the test lets them. */
const daemon = () => {
  const asked: string[] = [];
  const waits = new Map<string, { give: (answer: AntigravityLeft) => void; refuse: () => void }>();
  return {
    asked,
    read: (look: 'held' | 'now'): Promise<AntigravityLeft> => {
      asked.push(look);
      return new Promise((resolve, reject) =>
        waits.set(look, { give: resolve, refuse: () => reject(new Error('refused')) }),
      );
    },
    answer: (look: string, answer: AntigravityLeft) => interact(async () => waits.get(look)?.give(answer)),
    refuse: (look: string) => interact(async () => waits.get(look)?.refuse()),
  };
};
const text = (): string => view?.container.textContent ?? '';

describe('what is left on Antigravity, on a list', () => {
  it('stands in the slot Logins offers for it', () => {
    // Logins' own suite holds its slot to the same word.
    expect<string>(MACHINE_LEFT).toBe('logins.machine-left');
    expect(panelsInSlot(MACHINE_LEFT)).toEqual(['antigravity.left']);
  });

  it('shows the last numbers at once with their time, then the new ones in their place, and asks once', async () => {
    const d = daemon();
    const told: [string, boolean][] = [];
    view = await mount(
      <AntigravityLeftPanel
        read={d.read}
        look="list"
        clock={() => NOW}
        onShown={(tool, shown) => told.push([tool, shown])}
      />,
    );
    expect(view.container.innerHTML).toBe('');
    await d.answer('held', left(0.8, NOW - 7 * 60_000));
    expect(text()).toContain('80% left');
    expect(text()).toContain('Read 7 min ago');
    await d.answer('now', left(0.6, NOW));
    expect(text()).toContain('60% left');
    expect(text()).not.toContain('80% left');
    expect(text()).toContain('Read just now');
    // In the words and the order of the sign-in panel: five hours first, each with when it refills.
    expect(text()).toMatch(/Garden Models.*5 h.*25% left.*refills in 40 min.*Week.*60% left.*refills in 3 d/u);
    expect(d.asked).toEqual(['held', 'now']);
    expect(text()).toContain('Signed in, once for the whole machine');
    expect(told.at(-1)).toEqual(['antigravity', true]);
    await view.unmount();
    view = undefined;
    expect(told.at(-1)).toEqual(['antigravity', false]);
  });

  it('an old answer that comes late never takes the place of the new one', async () => {
    const d = daemon();
    view = await mount(<AntigravityLeftPanel read={d.read} look="status" clock={() => NOW} />);
    await d.answer('now', left(0.6, NOW));
    await d.answer('held', left(0.8, NOW - 60_000));
    expect(text()).toContain('60% left');
    expect(text()).not.toContain('80% left');
  });

  it('draws nothing at all where nobody can say that the machine is signed in, and where the read is refused', async () => {
    const d = daemon();
    const told: boolean[] = [];
    const drawn = (
      <AntigravityLeftPanel read={d.read} look="list" clock={() => NOW} onShown={(_, shown) => told.push(shown)} />
    );
    view = await mount(drawn);
    await d.answer('held', {});
    await d.answer('now', {});
    expect(view.container.innerHTML).toBe('');
    expect(told).not.toContain(true);
    await view.unmount();
    view = await mount(drawn);
    await d.refuse('held');
    await d.refuse('now');
    expect(view.container.innerHTML).toBe('');
  });

  it('signed in and no answer: the sentence, with the last numbers and their time, or with no number at all', async () => {
    const d = daemon();
    const reason = 'Antigravity did not answer. Sign in first, or try again in a moment.';
    view = await mount(<AntigravityLeftPanel read={d.read} look="status" clock={() => NOW} />);
    await d.answer('held', left(0.8, NOW - 60 * 60_000));
    await d.answer('now', { ...left(0.8, NOW - 60 * 60_000), reason });
    expect(text()).toContain(reason);
    expect(text()).toContain('Read 1 h ago');
    await view.unmount();
    view = await mount(<AntigravityLeftPanel read={d.read} look="status" clock={() => NOW} />);
    await d.answer('now', { reason });
    expect(text()).toContain(reason);
    expect(text()).not.toContain('%');
  });

  it('no answer on the Logins list: neither the words nor the green say that it is signed in', async () => {
    const d = daemon();
    view = await mount(<AntigravityLeftPanel read={d.read} look="list" clock={() => NOW} />);
    await d.answer('now', { ...left(0.8, NOW - 60_000), reason: 'Antigravity did not answer.' });
    expect(text()).toContain('One sign-in for the whole machine');
    expect(text()).not.toContain('Signed in');
    expect(view.container.querySelector('.text-ok')).toBeNull();
    expect(text()).not.toContain('●');
  });
});
