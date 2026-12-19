/**
 * The reply voice row names the model and where it runs, in one line ("Kokoro 82M, on <machine>"), and keeps the
 * sentences under it.
 */
import { describe, expect, it } from 'bun:test';
import type { ReplyVoiceView } from '../../../../../contract/index.ts';
import { ReplyVoiceRow, type ReplyVoiceState } from '../../../../../app/features/settings/reply-voice.tsx';
import { mount } from '../../../../support/app/dom.ts';

const view = (overrides: Partial<ReplyVoiceView> = {}): ReplyVoiceView => ({
  state: 'not_installed',
  machine: 'workbox',
  label: 'Kokoro 82M, a natural English reply voice',
  sizeBytes: 164_022_376,
  doneBytes: 0,
  loaded: false,
  ...overrides,
});

const stateOf = (reply: ReplyVoiceView | null): ReplyVoiceState => ({
  view: reply,
  busy: false,
  error: null,
  install: () => undefined,
  remove: () => undefined,
  cancel: () => undefined,
  lost: false,
  recheck: () => undefined,
});

describe('<ReplyVoiceRow>', () => {
  it('says the model and where it runs: "Kokoro 82M · runs on <machine>"', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(view())} speechReady={false} />);
    const title = mounted.container.querySelector('.fy-vs-body > p');
    expect(title?.textContent).toBe('Kokoro 82M, on workbox');
    expect(mounted.container.textContent).not.toContain('a natural English reply voice');
    await mounted.unmount();
  });

  it('keeps the existing sentences under the name', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(view({ state: 'ready' }))} speechReady={false} />);
    expect(mounted.container.textContent).toContain('Installed on workbox.');
    expect(mounted.container.textContent).toContain('Install speech on workbox above to hear it.');
    await mounted.unmount();
  });

  it('draws nothing before the machine has answered', async () => {
    const mounted = await mount(<ReplyVoiceRow state={stateOf(null)} speechReady={false} />);
    expect(mounted.container.textContent).toBe('');
    await mounted.unmount();
  });
});
