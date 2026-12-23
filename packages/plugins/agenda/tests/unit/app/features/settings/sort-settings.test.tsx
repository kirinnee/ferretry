import { describe, expect, it } from 'bun:test';

import { render, run } from '@ferretry/app/testing';
import { SortSettingsView } from '../../../../../app/features/settings/sort-settings.tsx';
import { DEFAULT_SORT_PREFERENCES, type SortPreferences } from '../../../../../app/lib/sort-preferences.ts';

const view = (preferences: SortPreferences = DEFAULT_SORT_PREFERENCES) => {
  const patches: object[] = [];
  const renderer = render(<SortSettingsView preferences={preferences} onChange={patch => patches.push(patch)} />);
  return { patches, renderer };
};

const radio = (renderer: ReturnType<typeof view>['renderer'], group: string, label: string) =>
  renderer.root
    .findAllByType('fieldset')
    .find(node => node.props['aria-label'] === group)
    ?.findAllByProps({ 'data-choice': '' })
    .find(node => node.children.includes(label));

describe('SortSettingsView', () => {
  it('says it is kept on this device and offers 44 px choices', () => {
    const { renderer } = view();
    expect(JSON.stringify(renderer.toJSON())).toContain('Kept on this device.');
    for (const node of renderer.root.findAllByProps({ 'data-choice': '' })) {
      expect(node.props.className).toContain('min-h-[44px]');
    }
  });

  it('marks today\u2019s values and patches only what was pressed', () => {
    const { patches, renderer } = view();
    expect(radio(renderer, 'Swipe left', 'Skip')?.props['aria-pressed']).toBe(true);
    expect(radio(renderer, 'Swipe right', 'Later')?.props['aria-pressed']).toBe(true);
    expect(radio(renderer, 'Later means', 'Tomorrow 9 AM')?.props['aria-pressed']).toBe(true);
    run(() => radio(renderer, 'Swipe left', 'Nothing')?.props.onClick());
    run(() => radio(renderer, 'Later means', '4 hours')?.props.onClick());
    run(() => radio(renderer, 'Show Skip and Later as', 'Menu')?.props.onClick());
    expect(patches).toEqual([{ left: 'nothing' }, { later: '4h' }, { show: 'menu' }]);
  });

  it('shows time and days only for Other', () => {
    const { patches, renderer } = view();
    expect(renderer.root.findAllByType('input')).toHaveLength(0);
    run(() => radio(renderer, 'Later means', 'Other')?.props.onClick());
    expect(patches).toEqual([{ later: { minute: 540, days: 1 } }]);
    const other = view({ ...DEFAULT_SORT_PREFERENCES, later: { minute: 480, days: 2 } });
    const [time, days] = other.renderer.root.findAllByType('input');
    expect(time?.props.value).toBe('08:00');
    expect(days?.props.value).toBe(2);
    run(() => time?.props.onChange({ target: { value: '07:30' } }));
    expect(other.patches).toEqual([{ later: { minute: 450, days: 2 } }]);
  });
});
