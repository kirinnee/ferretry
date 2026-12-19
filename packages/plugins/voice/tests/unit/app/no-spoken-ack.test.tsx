/**
 * Owner 2026-12-13: "dont make it immediately reply 'ok', that's kinda annoying". Voice mode no longer says a quick "Okay."
 * when a reply is slow to start: nothing is registered on the panel's banner slot for it, and its code is gone.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { voiceModeSlots } from '../../../app/lib/voice-mode/slots.tsx';
import { voiceSurfaces } from '../../../app/surfaces.tsx';

const app = join(import.meta.dir, '../../../app/lib/voice-mode');

describe('no spoken "Okay." filler', () => {
  it('registers nothing for an ack when the voice surfaces are built', () => {
    voiceSurfaces({} as never);
    expect(voiceModeSlots.banner.entries().some(entry => entry.id === 'ack')).toBe(false);
  });

  it('has no ack module left to say one', () => {
    expect(existsSync(join(app, 'ack.ts'))).toBe(false);
    expect(existsSync(join(app, 'ack-listener.tsx'))).toBe(false);
  });
});
