/** A held change is opened, never answered: told by who raised it, never by its title. */

import { describe, expect, it } from 'bun:test';
import { heldChangeHref, isHeldChange, OPEN_HELD_LABEL } from '../../../app/lib/held-change.ts';

describe('a held change', () => {
  it('is the kernel raising under its held-change key', () => {
    expect(isHeldChange({ raiser: 'kernel', raiseKey: 'config-held:0123' })).toBe(true);
    expect(isHeldChange({ raiser: 'kernel', raiseKey: 'config-held:0123.2' })).toBe(true);
  });

  it('is told on a list row by its raiser alone', () => {
    expect(isHeldChange({ raiser: 'kernel' })).toBe(true);
  });

  it('is never told by the title, and another raiser or key is not one', () => {
    expect(isHeldChange({ raiser: 'mcp', raiseKey: 'config-held:0123', title: 'Held change to x.yaml' } as never)).toBe(
      false,
    );
    expect(isHeldChange({ raiser: 'kernel', raiseKey: 'something-else:1' })).toBe(false);
    expect(isHeldChange({ raiser: undefined })).toBe(false);
  });

  it('opens Settings › Files of its machine', () => {
    expect(OPEN_HELD_LABEL).toBe('Open in Settings');
    expect(heldChangeHref('fy_daemon_x')).toBe('/d/fy_daemon_x/settings/kernel/files');
  });
});
