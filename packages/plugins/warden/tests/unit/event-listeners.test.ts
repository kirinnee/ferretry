import { describe, it } from 'bun:test';
import should from 'should';
import { toEach, wardenListeners } from '../../daemon/lib/event-listeners.ts';

describe('the daemon index’s event listeners', () => {
  it('should start with an empty list for each event a feature may listen to', () => {
    should(wardenListeners()).eql({ behind: [], cap: [] });
    // Two daemons never share a list.
    should(wardenListeners().cap).not.equal(wardenListeners().cap);
  });

  it('should give an event to every listener, in the order they registered, one at a time', async () => {
    const seen: string[] = [];
    const listeners = [
      async (event: string) => {
        await Promise.resolve();
        seen.push(`first:${event}`);
      },
      async (event: string) => void seen.push(`second:${event}`),
    ];

    await toEach(listeners)('e');

    should(seen).eql(['first:e', 'second:e']);
  });
});
