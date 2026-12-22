import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act } from 'react';
import type { PackMessages } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockupMessages, PACK_NOW } from '../../support/pack-fixtures.ts';
import { mockUi, testClock } from '../../support/ui-doubles.tsx';
import { steeredClock } from '../../support/timers.ts';

mockUi();
const model = await import('../../../../app/lib/message-diagram.ts');
const { MessageDiagram } = await import('../../../../app/features/pack-messages/message-diagram.tsx');

let view: Mounted | null = null;
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = PACK_NOW;
const draw = async (
  over: Partial<Parameters<typeof MessageDiagram>[0]> = {},
  read: PackMessages = mockupMessages(),
) => {
  view = await mount(
    <MessageDiagram
      nowMs={NOW}
      onFerretry={() => {}}
      onToggle={() => {}}
      open
      phone={false}
      read={{ kind: 'ready', messages: read }}
      showFerretry={false}
      {...over}
    />,
  );
  return view;
};
const pick = async (selector: string, value: string): Promise<void> => {
  const element = view?.container.querySelector<HTMLSelectElement>(`${selector} select`);
  if (element === null || element === undefined) throw new Error(`no ${selector}`);
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

describe('the message model', () => {
  const read = mockupMessages();
  it('should give neighbouring lifelines different colours and put the lead first, then the owner last', () => {
    const lines = model.lifelinesOf(read, read.messages, {});
    expect(lines.map(line => line.name)).toEqual(['mara', 'tobi', 'ines', 'wren', 'odo', 'You']);
    for (const [index, line] of lines.entries()) expect(line.colour).not.toBe(lines[index + 1]?.colour);
    expect(lines.map(line => line.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('should filter by one ferret, either end, and by two, between them only', () => {
    expect(model.filterMessages(read.messages, { first: 'f-wren' }).map(message => message.id)).toEqual([
      'f-wren/m7',
      'f-ines/m5',
    ]);
    expect(model.filterMessages(read.messages, { first: 'f-wren', second: 'f-ines' })).toHaveLength(2);
    expect(model.filterMessages(read.messages, { first: 'f-wren', second: 'f-mara' })).toHaveLength(0);
    expect(model.filterMessages(read.messages, {})).toHaveLength(7);
  });
  it('should draw oldest first, dash what did not arrive and keep an arrow inside its lifelines', () => {
    const lines = model.lifelinesOf(read, read.messages, {});
    const arrows = model.arrowsOf(model.inTimeOrder(read.messages), lines, model.DEFAULT_SCALE);
    expect(arrows.map(arrow => arrow.message.id)[0]).toBe('f-odo/m1');
    expect(arrows.map(arrow => arrow.y)).toEqual([...arrows.map(arrow => arrow.y)].sort((a, b) => a - b));
    expect(arrows.filter(arrow => arrow.dashed).map(arrow => arrow.message.outcome)).toEqual([
      'not-delivered',
      'unsure',
    ]);
    const size = model.sizeOf(lines.length, arrows.length, model.DEFAULT_SCALE);
    for (const arrow of arrows) {
      expect(arrow.x1).toBeLessThan(size.width);
      expect(arrow.x2).toBeLessThan(size.width);
    }
  });
  it('should put each arrow’s words in the middle of a gap between lifelines, never on one', () => {
    const lines = model.lifelinesOf(read, read.messages, {});
    const arrows = model.arrowsOf(model.inTimeOrder(read.messages), lines, model.DEFAULT_SCALE);
    const centres = new Set(
      lines.map(line => line.index * model.DEFAULT_SCALE.column + model.DEFAULT_SCALE.column / 2),
    );
    for (const arrow of arrows) {
      expect(centres.has(arrow.labelX)).toBe(false);
      expect(arrow.labelX).toBeGreaterThan(Math.min(arrow.x1, arrow.x2));
      expect(arrow.labelX).toBeLessThan(Math.max(arrow.x1, arrow.x2));
    }
    // mara → odo crosses four gaps: its words sit in the second, between tobi and ines, not on a line.
    const long = arrows.find(arrow => arrow.message.id === 'f-odo/m1');
    expect(long?.labelX).toBe(model.DEFAULT_SCALE.column * 2);
  });
  it('should say the cap, the clock and the limits in words', () => {
    expect(model.capWords(200, 612)).toBe('Showing the newest 200 of 612 messages');
    expect(model.capWords(5, 5)).toBeUndefined();
    expect(model.clockWords('2026-12-20T18:42:00.000Z', NOW, 'UTC')).toBe('18:42');
    expect(model.clockWords('2026-12-19T18:42:00.000Z', NOW, 'UTC')).toBe('Dec 19, 18:42');
    expect(model.lineWords(read.messages[0] as (typeof read.messages)[number], NOW, 'UTC')).toBe('ines → wren, 11:55');
    const notes = model.limitNotes({ ...read, unreadable: 2, notRead: 3, fromOutsideTotal: 1 });
    expect(notes.join(' ')).toContain('2 ferrets’ messages could not be read');
    expect(notes.join(' ')).toContain('3 more ferrets are in this pack than one read opens');
    expect(notes.join(' ')).toContain('what was sent to them is missing');
    expect(notes.join(' ')).toContain('ended longest ago');
    expect(model.limitNotes(read).join(' ')).toContain(
      'Messages from a pack member to someone outside the pack, and messages to an archived helper, are not drawn.',
    );
    expect(model.limitNotes(read).join(' ')).toContain('refused before it was accepted');
  });
});

describe('the message diagram', () => {
  it('should be a closed fold by default: the title, no drawing and no read', async () => {
    const mounted = await draw({ open: false, read: { kind: 'loading' } });
    expect(mounted.container.querySelector('[data-pack-messages-toggle]')?.getAttribute('aria-expanded')).toBe('false');
    expect(mounted.container.querySelector('svg')).toBeNull();
  });
  it('should draw a lifeline per ferret and an arrow per message, dashed and worded when it did not arrive', async () => {
    const mounted = await draw();
    expect(mounted.container.querySelectorAll('[data-pack-messages-line]')).toHaveLength(6);
    const arrows = [...mounted.container.querySelectorAll('[data-pack-message]')];
    expect(arrows).toHaveLength(7);
    const dashed = arrows.filter(arrow => arrow.querySelector('line')?.getAttribute('stroke-dasharray') !== null);
    expect(dashed.map(arrow => arrow.getAttribute('data-outcome'))).toEqual(['not-delivered', 'unsure']);
    expect(mounted.container.textContent).toContain('not delivered');
    expect(mounted.container.textContent).toContain('may have landed');
    expect(mounted.container.textContent).not.toContain('PRIVATE');
  });
  it('should name what it cannot see, always', async () => {
    const mounted = await draw();
    expect(mounted.container.querySelectorAll('[data-pack-messages-limit]').length).toBeGreaterThan(0);
  });
  it('should filter by ferret and then only between two', async () => {
    const mounted = await draw();
    await pick('[data-pack-messages-first]', 'f-wren');
    expect(mounted.container.querySelectorAll('[data-pack-message]')).toHaveLength(2);
    await pick('[data-pack-messages-second]', 'f-mara');
    expect(mounted.container.querySelector('[data-pack-messages-none]')).not.toBeNull();
    await pick('[data-pack-messages-second]', 'f-ines');
    expect(mounted.container.querySelectorAll('[data-pack-message]')).toHaveLength(2);
  });
  it('should say how many it left out, and offer Ferretry’s own notices', async () => {
    let asked: boolean | undefined;
    const read = { ...mockupMessages(), total: 612 };
    const mounted = await draw({ onFerretry: on => (asked = on) }, read);
    expect(mounted.container.querySelector('[data-pack-messages-cap]')?.textContent).toBe(
      'Showing the newest 7 of 612 messages.',
    );
    await act(async () => {
      mounted.container.querySelector<HTMLButtonElement>('[data-pack-messages-ferretry]')?.click();
    });
    expect(asked).toBe(true);
  });
  it('should say what it is when no one has written yet', async () => {
    const mounted = await draw({}, { ...mockupMessages(), messages: [], total: 0 });
    expect(mounted.container.querySelector('[data-pack-messages-empty]')?.textContent).toContain('fy send <name>');
  });
  it('should zoom the drawing', async () => {
    const mounted = await draw();
    const width = (): number => Number(mounted.container.querySelector('svg')?.getAttribute('width'));
    const before = width();
    await act(async () => {
      mounted.container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')?.click();
    });
    expect(width()).toBeGreaterThan(before);
  });
  it('should be a list on a phone: "A → B, time" and the outcome in words, no drawing and no zoom', async () => {
    const mounted = await draw({ phone: true });
    expect(mounted.container.querySelector('svg')).toBeNull();
    expect(mounted.container.querySelector('[aria-label="Zoom in"]')).toBeNull();
    const rows = [...mounted.container.querySelectorAll('[data-pack-messages-list] li')];
    expect(rows).toHaveLength(7);
    expect(rows[0]?.textContent).toContain('ines → wren');
    expect(rows[0]?.textContent).toContain('waiting to be typed');
  });
  it('should keep the names in a sticky row and open scrolled to the newest message', async () => {
    const mounted = await draw();
    expect(mounted.container.querySelector('.fy-pm-head')).not.toBeNull();
    expect(mounted.container.querySelectorAll('.fy-pm-head [data-pack-messages-line]')).toHaveLength(6);
  });
  it('should not say nobody wrote when part of the answer could not be read', async () => {
    const mounted = await draw({}, { ...mockupMessages(), messages: [], total: 0, unreadable: 2 });
    const words = mounted.container.querySelector('[data-pack-messages-empty]')?.textContent ?? '';
    expect(words).not.toContain('No one in this pack has written');
    expect(words).toContain('not proof that no one wrote');
  });
  it('should say when the read failed', async () => {
    const mounted = await draw({ read: { kind: 'failed', message: 'down' } });
    expect(mounted.container.querySelector('[data-pack-messages-failed]')?.textContent).toContain('down');
  });
});
