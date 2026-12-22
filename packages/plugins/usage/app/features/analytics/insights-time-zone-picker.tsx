/** "Days in …": which clock Insights counts a day on. The first option is this device's zone; the choice is kept on this device. */
import { SelectBox } from '@ferretry/app/ui';
import { useId, useMemo } from 'react';

import { DEVICE_TIME_ZONE, deviceTimeZone, knownTimeZones } from '../../lib/insights-time-zone.ts';

export interface InsightsTimeZonePickerProps {
  /** `device` or an IANA zone. */
  readonly choice: string;
  readonly onChoose: (choice: string) => void;
}

export function InsightsTimeZonePicker({ choice, onChoose }: InsightsTimeZonePickerProps) {
  const id = useId();
  const device = deviceTimeZone();
  const zones = useMemo(() => knownTimeZones(), []);
  return (
    <div className="flex min-w-0 items-center gap-xs text-meta text-muted" data-insights-time-zone="">
      <label htmlFor={id} className="shrink-0">
        Days in
      </label>
      <SelectBox
        id={id}
        className="min-w-0 max-w-[14rem] flex-1"
        label="Days in"
        value={choice}
        onChange={onChoose}
        options={[
          { value: DEVICE_TIME_ZONE, label: `This device (${device})` },
          ...zones.map(zone => ({ value: zone, label: zone })),
        ]}
      />
    </div>
  );
}
