import { describe, expect, test } from 'bun:test';
import { LoginUsage, tighterWindow, usageTone, wholeLeft } from '../../../src/ui/login-usage.tsx';
import { mount } from '../../support/dom.ts';

describe('one login and what is left on it', () => {
  test('a bar is what is LEFT, in a number and in words, with its reset', async () => {
    const view = await mount(
      <LoginUsage
        name="Claude · work"
        fiveHour={{ left: 17.6, resets: 'refills in 1 h 40 min' }}
        week={{ left: 54 }}
      />,
    );
    const [five, week] = [...view.container.querySelectorAll('.fy-usage-bar__track')];
    expect(five?.getAttribute('aria-label')).toBe('5 h: 18% left');
    expect(week?.getAttribute('aria-label')).toBe('Week: 54% left');
    expect(view.container.querySelector<HTMLElement>('.fy-usage-bar__fill')?.style.width).toBe('18%');
    expect(view.container.textContent).toContain('refills in 1 h 40 min');
    await view.unmount();
  });

  test('a window nobody measured is left out: money and a note stand without a bar', async () => {
    const view = await mount(<LoginUsage name="DeepSeek" money="$12.40 left" note="no usage data" />);
    expect(view.container.querySelector('.fy-usage-bar__track')).toBeNull();
    expect(view.container.textContent).toBe('DeepSeek$12.40 leftno usage data');
    await view.unmount();
  });

  test('the name is cut by default and whole where the caller asks for it', async () => {
    const long = 'Claude · a name a person gave this login that is long';
    const cut = await mount(<LoginUsage name={long} week={{ left: 40 }} />);
    expect(cut.container.querySelector('.fy-login-usage__name')?.className).not.toContain('--whole');
    await cut.unmount();
    const whole = await mount(<LoginUsage name={long} wholeName week={{ left: 40 }} />);
    expect(whole.container.querySelector('.fy-login-usage__name')?.className).toContain('fy-login-usage__name--whole');
    expect(whole.container.querySelector('.fy-login-usage__name')?.textContent).toBe(long);
    await whole.unmount();
  });

  test('in a list it is ONE number: the window that runs out first, the week between equals', async () => {
    const view = await mount(
      <LoginUsage
        fiveHour={{ left: 60, resets: 'refills in 1 h' }}
        name="GLM"
        tightest
        week={{ left: 22, resets: 'refills Fri' }}
      />,
    );
    expect(view.container.textContent).toBe('GLMrefills Fri22% left');
    expect(view.container.querySelectorAll('.fy-usage-bar__track')).toHaveLength(1);
    await view.unmount();
    expect(tighterWindow({ left: 5 }, { left: 5, resets: 'refills Fri' })?.resets).toBe('refills Fri');
    expect(tighterWindow({ left: 5 }, { left: 80 })?.left).toBe(5);
    expect(tighterWindow(undefined, undefined)).toBeUndefined();
  });

  test('a state stands in place of the number: one thing per row', async () => {
    const view = await mount(
      <LoginUsage
        fiveHour={{ left: 31, resets: 'refills in 1 h' }}
        name="Claude"
        state={<i>Paused by your limit</i>}
        tightest
      />,
    );
    expect(view.container.textContent).toBe('ClaudePaused by your limit');
    await view.unmount();
  });

  test('the tone follows the number as it is said', () => {
    expect([10.4, 10.6, 25.4, 25.6].map(usageTone)).toEqual(['err', 'warn', 'warn', 'ok']);
    expect([wholeLeft(-3), wholeLeft(130)]).toEqual([0, 100]);
  });
});
