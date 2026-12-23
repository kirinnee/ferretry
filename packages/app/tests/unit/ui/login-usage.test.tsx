import { describe, expect, test } from 'bun:test';
import { LoginUsage, usageTone, wholeLeft } from '../../../src/ui/login-usage.tsx';
import { mount } from '../../support/dom.ts';

describe('one login and what is left on it', () => {
  test('a bar is what is LEFT, in a number and in words, with its reset', async () => {
    const view = await mount(
      <LoginUsage name="Claude · work" fiveHour={{ left: 17.6, resets: 'full in 1 h 40 min' }} week={{ left: 54 }} />,
    );
    const [five, week] = [...view.container.querySelectorAll('.fy-usage-bar__track')];
    expect(five?.getAttribute('aria-label')).toBe('5 h: 18% left');
    expect(week?.getAttribute('aria-label')).toBe('Week: 54% left');
    expect(view.container.querySelector<HTMLElement>('.fy-usage-bar__fill')?.style.width).toBe('18%');
    expect(view.container.textContent).toContain('full in 1 h 40 min');
    await view.unmount();
  });

  test('a window nobody measured is left out: money and a note stand without a bar', async () => {
    const view = await mount(<LoginUsage name="DeepSeek" money="$102.82 left" note="no usage data" />);
    expect(view.container.querySelector('.fy-usage-bar__track')).toBeNull();
    expect(view.container.textContent).toBe('DeepSeek$102.82 leftno usage data');
    await view.unmount();
  });

  test('the tone follows the number as it is said', () => {
    expect([10.4, 10.6, 25.4, 25.6].map(usageTone)).toEqual(['err', 'warn', 'warn', 'ok']);
    expect([wholeLeft(-3), wholeLeft(130)]).toEqual([0, 100]);
  });
});
