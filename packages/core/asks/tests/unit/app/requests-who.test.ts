/** Who asks, in the words of a row, and the two sentences of the page that say how many wait and that nothing else does. */
import { describe, expect, it } from 'bun:test';
import { callsignWords, THIS_COMPUTER, whoAsks } from '../../../app/features/requests/requests-who.ts';
import { closingSentence, waitingLine } from '../../../app/features/requests/waiting-count.ts';

describe('who asks', () => {
  it('is the ferret by its name for a ferret’s Request, and This computer for the machine’s', () => {
    const names = new Map([['f1', 'ms-98']]);
    expect(whoAsks({ raisedBy: 'agent', from: 'f1' }, names)).toBe('Ms-98');
    expect(whoAsks({ raisedBy: 'agent', from: 'f2' }, names)).toBe('F2');
    expect(whoAsks({ raisedBy: 'daemon' }, names)).toBe(THIS_COMPUTER);
    expect(whoAsks({ raisedBy: 'human', from: 'f1' }, names)).toBe(THIS_COMPUTER);
  });

  it('cases a callsign the way the app does, a system ferret’s digits in capitals', () => {
    expect(callsignWords('ms-98')).toBe('Ms-98');
    expect(callsignWords('  quick-fox ')).toBe('Quick-Fox');
    expect(callsignWords('warden-00002a')).toBe('warden-00002A');
    expect(callsignWords('warden-000000')).toBe('Warden-000000');
  });
});

describe('the line with the number', () => {
  it('says requests when every one counted is a Request, things when the Agenda-off number holds more, and nothing for none', () => {
    expect(waitingLine(6, 6)).toBe('6 requests wait for you.');
    expect(waitingLine(1, 1)).toBe('1 request waits for you.');
    expect(waitingLine(3, 1)).toBe('3 things wait for you.');
    expect(waitingLine(0, 0)).toBeNull();
  });

  it('closes the page with one sentence: all of it, or what is left beside the Requests above', () => {
    expect(closingSentence(0)).toBe('Nothing is waiting on you.');
    expect(closingSentence(2)).toBe('Nothing else is waiting on you.');
  });
});
