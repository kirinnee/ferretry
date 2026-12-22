import { afterEach, describe, expect, test } from 'bun:test';
import { ComposerDraftProvider } from '@ferretry/app';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { sendFilesAtOnce } from '../../../app/lib/voice-mode/send-files-at-once.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';
import { pageClock } from '../../support/app/page-clock.ts';

/**
 * WHAT VOICE MODE TAKES OUT OF THE COMPOSER (owner, round 7): the dictation mic is not drawn while the mode is on, and a file
 * attached to the composer is sent at once, because no Send is drawn to press. (The picture of the whole row, with Send and
 * Interrupt hidden, is `voice-mode-inline.visual.test.ts`.)
 */

let mounted: Mounted | null = null;
let stop: (() => void) | null = null;
afterEach(async () => {
  stop?.();
  stop = null;
  await mounted?.unmount();
  mounted = null;
});

describe('the dictation mic while voice mode is on', () => {
  test('it is drawn with voice mode off, gone while it is on, and back when it ends', async () => {
    const { DictationPanel, voiceMode } = voiceSurfaces({ call: async () => ({}) } as never);
    const binding = { draft: '', onDraftChange: () => undefined, ferretId: 'ferret-1' };
    mounted = await mount(
      <ComposerDraftProvider binding={binding}>
        <DictationPanel subject="ferret-1" />
      </ComposerDraftProvider>,
    );
    const mic = () => mounted?.container.querySelector('button[aria-label^="Dictat"]') ?? null;
    await clockOf.wait(50);
    expect(mic()).not.toBeNull();
    await interact(async () => voiceMode.start('ferret-1', 'Studio Mac'));
    expect(mic()).toBeNull();
    // Another ferret's voice mode leaves this one's mic alone.
    await interact(async () => voiceMode.end('ferret-1'));
    expect(mic()).not.toBeNull();
  });
});

/** A composer as the real one draws what the watcher reads: a form with Talk controls, a Send, and a tray chip per file. */
const composer = () => {
  document.body.innerHTML = `
    <form class="fy-composer" id="c">
      <div data-voice-mode-controls></div>
      <ul id="tray"></ul>
      <textarea></textarea>
      <button type="submit" data-composer-send disabled></button>
    </form>`;
  const form = document.getElementById('c') as HTMLFormElement;
  const send = form.querySelector('[data-composer-send]') as HTMLButtonElement;
  const submits: number[] = [];
  form.requestSubmit = () => void submits.push(1);
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  /** What the composer does on an attach: the chip appears and Send is held while it uploads, then released. */
  const attach = (upload: 'done' | 'pending' | 'failed') => {
    const tray = document.getElementById('tray') as HTMLElement;
    tray.innerHTML = '<li><span title="shot.png">shot.png</span></li>';
    send.disabled = true;
    if (upload === 'done') send.disabled = false;
  };
  return { form, send, submits, file, attach };
};

const clockOf = pageClock();
const settle = (ms = 120): Promise<void> => clockOf.wait(ms);

describe('a file attached while voice mode is on is sent at once', () => {
  test('a pasted file is submitted by the composer once it is on the tray and its upload is done', async () => {
    const { form, send, submits, file, attach } = composer();
    stop = sendFilesAtOnce(document);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
    form.querySelector('textarea')?.dispatchEvent(paste);
    attach('pending');
    await settle();
    expect(submits).toEqual([]);
    send.disabled = false;
    await settle();
    expect(submits).toEqual([1]);
    // Once: a later change on the form does not send it again.
    send.disabled = true;
    send.disabled = false;
    await settle();
    expect(submits).toEqual([1]);
  });

  test('typed words with no file are never submitted by it: Enter is the person’s', async () => {
    const { form, send, submits } = composer();
    stop = sendFilesAtOnce(document);
    send.disabled = false;
    form.querySelector('textarea')?.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(submits).toEqual([]);
  });

  test('a file that never reached the tray sends nothing, even though Send is enabled by typed words', async () => {
    const { form, send, submits, file } = composer();
    send.disabled = false;
    stop = sendFilesAtOnce(document);
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
    form.dispatchEvent(drop);
    await settle();
    expect(submits).toEqual([]);
  });

  test('a composer that is not in voice mode (no Talk controls in it) is never touched', async () => {
    const { form, send, submits, file, attach } = composer();
    form.querySelector('[data-voice-mode-controls]')?.remove();
    stop = sendFilesAtOnce(document);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
    form.querySelector('textarea')?.dispatchEvent(paste);
    attach('done');
    send.disabled = false;
    await settle();
    expect(submits).toEqual([]);
  });

  test('the attach control\u2019s file input is watched too, and a composer that leaves voice mode while it waits is let go', async () => {
    const { form, send, submits, file, attach } = composer();
    stop = sendFilesAtOnce(document);
    const input = document.createElement('input');
    input.type = 'file';
    Object.defineProperty(input, 'files', { value: [file] });
    form.append(input);
    input.dispatchEvent(new Event('change', { bubbles: true }));
    attach('pending');
    // Voice mode ends before the upload does: the composer is no longer in voice mode, so nothing is submitted for it.
    form.querySelector('[data-voice-mode-controls]')?.remove();
    await settle();
    send.disabled = false;
    await settle();
    expect(submits).toEqual([]);
  });

  test('stopping the watch (voice mode ended) lets a later file wait for Send as it always did', async () => {
    const { form, submits, file, attach } = composer();
    stop = sendFilesAtOnce(document);
    stop();
    stop = null;
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
    form.querySelector('textarea')?.dispatchEvent(paste);
    attach('done');
    await settle();
    expect(submits).toEqual([]);
  });
});

/**
 * TYPED WORDS GO WITH ENTER, ON A PHONE TOO (review of round 7). Voice mode draws no Send, and on a touch phone the composer's own
 * bare Enter is a new line, so the watcher takes Enter itself. The "composer's own Enter" below is a bubble-phase listener that
 * inserts a new line, as the phone default does; it must never run in voice mode, and must keep running outside it.
 */
describe('a bare Enter sends the typed words while voice mode is on (touch phone included)', () => {
  const press = (target: Element, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  /** A phone: coarse pointer, so the composer's own Enter would add a new line. */
  const phone = () => {
    const parts = composer();
    const field = parts.form.querySelector('textarea') as HTMLTextAreaElement;
    const ownEnter: string[] = [];
    document.addEventListener('keydown', event => void ownEnter.push(`${event.key}:${event.defaultPrevented}`));
    return { ...parts, field, ownEnter };
  };

  test('Enter submits the composer’s own form, takes the key from its handler, and Shift+Enter is still a new line', async () => {
    const { send, field, submits, ownEnter } = phone();
    stop = sendFilesAtOnce(document);
    send.disabled = false;
    const sent = press(field);
    expect(sent.defaultPrevented).toBe(true);
    expect(submits).toEqual([1]);
    expect(ownEnter).toEqual([]);
    const line = press(field, { shiftKey: true });
    expect(line.defaultPrevented).toBe(false);
    press(field, { altKey: true });
    expect(submits).toEqual([1]);
  });

  test('nothing is sent with nothing to send, mid-composition, while a completion list is open, or by another key or element', () => {
    const { form, send, field, submits } = phone();
    stop = sendFilesAtOnce(document);
    // Send is disabled: nothing typed, or an upload is still holding it.
    expect(press(field).defaultPrevented).toBe(false);
    send.disabled = false;
    press(field, { isComposing: true });
    field.setAttribute('aria-expanded', 'true');
    press(field);
    field.removeAttribute('aria-expanded');
    press(field, { key: 'a' });
    press(send);
    form.querySelector('[data-composer-send]')?.remove();
    press(field);
    expect(submits).toEqual([]);
  });

  test('outside voice mode, and once the watch has stopped, Enter stays the composer’s own (a new line on a phone)', () => {
    const { form, send, field, submits, ownEnter } = phone();
    send.disabled = false;
    form.querySelector('[data-voice-mode-controls]')?.remove();
    stop = sendFilesAtOnce(document);
    press(field);
    expect(submits).toEqual([]);
    expect(ownEnter).toEqual(['Enter:false']);
    stop();
    stop = null;
    press(document.body);
    expect(submits).toEqual([]);
  });
});
