import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { at } from './support.ts';
import { createLinkTable } from '../../../../daemon/lib/link-state/table.ts';

describe('the link table', () => {
  test('a host never heard from is down since the daemon started', async () => {
    const clock = fixedClock();
    const table = createLinkTable({ clock });
    await clock.advance(60_000);
    expect(table.reach('h1')).toEqual({ state: 'down', since: at('2026-11-06T09:00:00.000Z') });
  });

  test('a first down is no change; up and down after it are', async () => {
    const clock = fixedClock();
    const table = createLinkTable({ clock });
    expect(table.set('h1', 'down')).toBe(false);
    await clock.advance(1_000);
    expect(table.set('h1', 'up')).toBe(true);
    expect(table.reach('h1')).toEqual({ state: 'up', since: at('2026-11-06T09:00:01.000Z') });
    await clock.advance(1_000);
    expect(table.set('h1', 'down')).toBe(true);
    expect(table.reach('h1')).toEqual({ state: 'down', since: at('2026-11-06T09:00:02.000Z') });
  });

  test('a repeat is not a change and keeps its since', async () => {
    const clock = fixedClock();
    const table = createLinkTable({ clock });
    table.set('h1', 'up');
    await clock.advance(5_000);
    expect(table.set('h1', 'up')).toBe(false);
    expect(table.reach('h1').since).toBe(at('2026-11-06T09:00:00.000Z'));
  });

  test('every change is told once, a throwing listener does not stop the rest, and a cancelled one hears nothing', () => {
    const table = createLinkTable({ clock: fixedClock() });
    const heard: string[] = [];
    table.onChange(() => {
      throw new Error('bad listener');
    });
    const cancel = table.onChange(({ host, link }) => heard.push(`${host} ${link.state}`));
    table.set('h1', 'up');
    table.set('h1', 'up');
    cancel();
    table.set('h1', 'down');
    expect(heard).toEqual(['h1 up']);
  });
});
