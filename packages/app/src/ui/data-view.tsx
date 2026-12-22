/**
 * PRACTICAL OR COOL: how this device draws numbers. Practical is the tables and lists as they are; Cool adds a drawing
 * beside the same figures. One choice for every page that offers both, kept in this browser like the theme.
 */
import { devicePreference } from '../storage/device-preference.ts';
import { localKey } from '../storage/names.ts';
import { SegmentedChoice } from './segmented-choice.tsx';

export type DataView = 'practical' | 'cool';

const preference = devicePreference<DataView>(localKey('app', 'data-view'), ['practical', 'cool'], 'practical');

/** The live choice; `practical` for static rendering and for a stored value that is anything else. */
export const useDataView = preference.use;

const OPTIONS = [
  { value: 'practical', label: 'Practical' },
  { value: 'cool', label: 'Cool' },
] as const;

export function DataViewSwitch() {
  return (
    <SegmentedChoice
      label="How numbers are shown"
      layout="fit"
      onChange={preference.write}
      options={OPTIONS}
      size="sm"
      value={useDataView()}
    />
  );
}
