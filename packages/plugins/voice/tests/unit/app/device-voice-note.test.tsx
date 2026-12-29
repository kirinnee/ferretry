import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { DeviceVoiceNote } from '../../../app/components/device-voice-note.tsx';
import type { DeviceCall } from '../../../app/lib/voice-mode/session-voice.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const SLOW: DeviceCall = { why: 'too_slow', mute: false };
const STAYS_MS = 60;
const show = async (device: DeviceCall, reading: boolean) => {
  const note = (
    <DeviceVoiceNote device={device} machine="desk" reading={reading} staysMs={STAYS_MS} takeAnyway={() => 'next'} />
  );
  if (mounted === null) mounted = await mount(note);
  else await mounted.render(note);
};
const text = () => mounted?.container.querySelector('[data-voice-mode-device-reads]')?.textContent ?? null;
const pass = (ms: number) => interact(() => new Promise<void>(resolve => setTimeout(resolve, ms)));

describe('the line that says whose voice reads', () => {
  test('it waits for the first word, stays a while after it, also between two lines, and then the call has the room', async () => {
    await show(SLOW, false);
    await pass(STAYS_MS * 2);
    expect(text()).toContain('desk is too slow');
    await show(SLOW, true);
    await show(SLOW, false);
    expect(text()).toContain('desk is too slow');
    await pass(STAYS_MS * 2);
    expect(text()).toBeNull();
  });

  test('with no voice at all nothing is heard, so it stays', async () => {
    await show({ why: 'too_slow', mute: true }, false);
    await pass(STAYS_MS * 2);
    expect(text()).toContain('the replies stay text');
  });

  test('the answer to a press is read in its own time', async () => {
    await show(SLOW, true);
    await interact(() => mounted?.container.querySelector<HTMLElement>('[data-voice-mode-anyway]')?.click());
    expect(text()).toContain("desk's voice reads from the next call on.");
    await pass(STAYS_MS * 2);
    expect(text()).toBeNull();
  });
});
