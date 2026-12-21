/**
 * SETTINGS › THIS DEVICE › TABS: whether the ferret page's tabs run along the top or down a slim rail at the side. Kept in this
 * browser (`tab-orientation`), never on a machine. A phone always draws the top row, so the row says so rather than offering a
 * choice that would do nothing there.
 */
import { Segmented, SettingRow } from '../compose/setting-row.tsx';
import { type TabOrientation, useTabOrientation, writeTabOrientation } from '../ui/tab-orientation.ts';

export function TabOrientationSetting() {
  const value = useTabOrientation();
  return (
    <SettingRow
      settingId="tab-orientation"
      name="Tab bar"
      hint={value === 'vertical' ? 'A rail down the side of the panel' : 'A row along the top of the panel'}
      explanation="Every terminal, browser page and panel is one tab in one bar. Choose whether it runs along the top or down a slim rail at the left of the panel. A phone always shows the top row."
      wide
      control={() => (
        <Segmented<TabOrientation>
          label="Tab bar"
          value={value}
          onChange={writeTabOrientation}
          options={[
            { id: 'horizontal', label: 'Top' },
            { id: 'vertical', label: 'Side rail' },
          ]}
        />
      )}
    />
  );
}
