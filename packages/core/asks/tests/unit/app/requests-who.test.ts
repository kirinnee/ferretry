/** Who asks, in the words of a row, and the two sentences of the page that say how many wait and that nothing else does. */
import { describe, expect, it } from 'bun:test';
import { callsignWords, whoAsks } from '../../../app/features/requests/requests-who.ts';

describe('who asks', () => {
  it('is the ferret by its name for a ferret’s Request, and nobody for the machine’s', () => {
    const names = new Map([['f1', 'ms-98']]);
    expect(whoAsks({ raisedBy: 'agent', from: 'f1' }, names)).toBe('Ms-98');
    expect(whoAsks({ raisedBy: 'agent', from: 'f2' }, names)).toBe('F2');
    expect(whoAsks({ raisedBy: 'daemon' }, names)).toBeUndefined();
    expect(whoAsks({ raisedBy: 'human', from: 'f1' }, names)).toBeUndefined();
  });

  it('cases a callsign the way the app does, a system ferret’s digits in capitals', () => {
    expect(callsignWords('ms-98')).toBe('Ms-98');
    expect(callsignWords('  quick-fox ')).toBe('Quick-Fox');
    expect(callsignWords('warden-00002a')).toBe('warden-00002A');
    expect(callsignWords('warden-000000')).toBe('Warden-000000');
  });
});
