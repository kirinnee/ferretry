import { beforeEach, describe, expect, it } from 'bun:test';
import { useDeviceBusy } from '@ferretry/app';
import { forgetDeviceBusy, interact, mount } from '@ferretry/app/testing';
import { createVoiceModeStore } from '../../../app/lib/voice-mode/voice-mode-store.ts';

function Probe() {
  return <span data-busy={String(useDeviceBusy())} />;
}

// Other suites of this process end with a call still open.
beforeEach(forgetDeviceBusy);

describe('a call holds the device busy, so that nothing opens by itself over it', () => {
  it('from its start to every way it can end: hung up, broken with a sentence, stopped by its ferret', async () => {
    const view = await mount(<Probe />);
    const busy = (): string | null | undefined => view.container.querySelector('span')?.getAttribute('data-busy');
    const store = createVoiceModeStore();
    expect(busy()).toBe('false');
    for (const end of [
      () => store.end('f1'),
      () => store.end('f1', 'Lost desk.', undefined, true),
      () => store.end('f1', 'The ferret stopped.', undefined, false, true),
    ]) {
      await interact(() => store.start('f1', 'desk'));
      expect(busy()).toBe('true');
      await interact(() => store.setMuted('f1', true));
      expect(busy()).toBe('true');
      await interact(end);
      // The sentence an ended call leaves behind is not a call.
      expect(busy()).toBe('false');
      await interact(() => store.dismiss('f1'));
      expect(busy()).toBe('false');
    }
    await view.unmount();
  });

  it('until the last of two calls has ended', async () => {
    const view = await mount(<Probe />);
    const busy = (): string | null | undefined => view.container.querySelector('span')?.getAttribute('data-busy');
    const store = createVoiceModeStore();
    await interact(() => {
      store.start('f1', 'desk');
      store.start('f2', 'desk');
      store.end('f1');
    });
    expect(busy()).toBe('true');
    await interact(() => store.end('f2'));
    expect(busy()).toBe('false');
    await view.unmount();
  });
});
