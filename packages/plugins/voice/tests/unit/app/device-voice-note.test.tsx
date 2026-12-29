import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';
import { DeviceVoiceNote } from '../../../app/components/device-voice-note.tsx';
import type { DeviceCall } from '../../../app/lib/voice-mode/session-voice.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const SLOW: DeviceCall = { why: 'too_slow', mute: false };
const { wait: pass } = pageClock();
const show = async (device: DeviceCall, reading: boolean) => {
  const note = (
    <DeviceVoiceNote device={device} machine="desk" reading={reading} takeAnyway={() => 'next'} />
  );
  if (mounted === null) mounted = await mount(note);
  else await mounted.render(note);
};
const text = () => mounted?.container.querySelector('[data-voice-mode-device-reads]')?.textContent ?? null;

describe('the line that says whose voice reads', () => {
  test('it waits for the first word, stays a while after it, also between two lines, and then the call has the room', async () => {
    await show(SLOW, false);
    await pass(20_000);
    expect(text()).toContain('desk is too slow');
    await show(SLOW, true);
    await show(SLOW, false);
    await pass(14_000);
    expect(text()).toContain('desk is too slow');
    await pass(2_000);
    expect(text()).toBeNull();
  });

  test('with no voice at all nothing is heard, so it stays', async () => {
    await show({ why: 'too_slow', mute: true }, false);
    await pass(20_000);
    expect(text()).toContain('the replies stay text');
  });

  test('the answer to a press is read in its own time', async () => {
    await show(SLOW, true);
    await interact(() => mounted?.container.querySelector<HTMLElement>('[data-voice-mode-anyway]')?.click());
    expect(text()).toContain("desk's voice reads from the next call on.");
    await pass(20_000);
    expect(text()).toBeNull();
  });
});
