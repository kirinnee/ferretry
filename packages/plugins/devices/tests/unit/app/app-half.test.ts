import { describe, expect, it } from 'bun:test';
import app from '../../../app/index.ts';
import manifest from '../../../manifest.ts';
import { phoneClient } from '../../support/app-client.ts';

describe('the Devices app half', () => {
  const half = app.build?.({ manifest, client: phoneClient(() => undefined).client });

  it('declares one panel beside a ferret: the phone tab', () => {
    expect(manifest.ui?.panels?.map(panel => `${panel.slot}/${panel.id}`)).toEqual(['ferret.side/phones']);
    expect(Object.keys(half?.panels ?? {})).toEqual(['phones']);
  });

  it('draws nothing without a ferret to sit beside, and the panel with one', () => {
    const draw = half?.panels.phones;
    expect(draw?.({})).toBeNull();
    expect(draw?.({ subject: 'ferret-1' })).not.toBeNull();
  });
});
