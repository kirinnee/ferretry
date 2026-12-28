/**
 * A FILE ATTACHED WHILE VOICE MODE IS ON IS SENT AT ONCE (owner, round 7: "if i add a picture half way speaking it should just
 * send it too"). Voice mode draws no Send button, so nothing would ever press it: the composer holds the file on its tray and
 * the person is left waiting for a button that is not there.
 *
 * This watches the page for the three ways a file reaches the composer (a paste, a drop, the attach control's file input) while
 * voice mode is on, and once the composer has the file on its tray and holds nothing back (Send is enabled: every upload is done),
 * submits the composer's own form. That is the composer's own send, so it carries the typed words (if any), the file, and the
 * same outbox, ordering and failure notice as a press of Send did. The file is a message of its own: the utterance being heard is
 * sent by the machine after its pause and arrives beside it (the machine's send of an utterance has no attachment to ride on, so a picture added half way through speaking goes
 * ahead as its own message, not merged into the utterance).
 *
 * THE SAME GOES FOR TYPED WORDS (review of the round-7 PR): on a touch phone a bare Enter is a new line (`composerEnterAction`), and
 * voice mode draws no Send, so words typed on a phone could never go. In voice mode a bare Enter in the composer's text field
 * therefore submits the form on every device; Shift+Enter is still a new line, and outside voice mode nothing here runs.
 *
 * It only reads the composer from outside (the form's `data-composer-send` button and the tray's file names): the composer is not
 * edited, and a composer that is not in voice mode (no Talk controls in it) is never touched.
 */

import { fitPlainName, plainName } from '@ferretry/plugin-conversation/contract';

/** How long a file that never made it to a sendable tray (an upload that failed) is waited for before it is let go. */
const GIVE_UP_MS = 60_000;
/** Lets the composer's own handler put the file on its tray first (it runs after this page-level listener). */
const SETTLE_MS = 50;

interface Waiting {
  readonly names: Set<string>;
  readonly observer: MutationObserver;
  readonly giveUp: ReturnType<typeof setTimeout>;
}

const composerOf = (target: EventTarget | null): HTMLFormElement | null => {
  if (!(target instanceof Element)) return null;
  const form = target.closest('form.fy-composer');
  // Only a composer that has the voice controls in it is in voice mode.
  return form instanceof HTMLFormElement && form.querySelector('[data-voice-mode-controls]') !== null ? form : null;
};

const filesOf = (event: Event): readonly File[] => {
  if (event.type === 'paste') return Array.from((event as ClipboardEvent).clipboardData?.files ?? []);
  if (event.type === 'drop') return Array.from((event as DragEvent).dataTransfer?.files ?? []);
  const target = event.target;
  return target instanceof HTMLInputElement && target.type === 'file' ? Array.from(target.files ?? []) : [];
};

/** The file names the composer's tray shows (a numbered file shows the name a person knows: its number's prefix is not drawn) (each chip names its file in a `title`). */
const trayNames = (form: HTMLFormElement): ReadonlySet<string> =>
  new Set(Array.from(form.querySelectorAll('[title]'), node => node.getAttribute('title') ?? ''));

/** Starts watching; returns the call that stops. */
export function sendFilesAtOnce(page: Document = document): () => void {
  const waiting = new Map<HTMLFormElement, Waiting>();

  const release = (form: HTMLFormElement): void => {
    const held = waiting.get(form);
    if (held === undefined) return;
    held.observer.disconnect();
    clearTimeout(held.giveUp);
    waiting.delete(form);
  };

  const check = (form: HTMLFormElement): void => {
    const held = waiting.get(form);
    if (held === undefined) return;
    if (!form.isConnected || form.querySelector('[data-voice-mode-controls]') === null) {
      release(form);
      return;
    }
    const send = form.querySelector('[data-composer-send]');
    const shown = trayNames(form);
    // On the tray, and nothing holds the send back (a file still uploading, or one that failed, disables Send).
    if (!(send instanceof HTMLButtonElement) || send.disabled || ![...held.names].every(name => shown.has(name)))
      return;
    release(form);
    form.requestSubmit();
  };

  const wait = (form: HTMLFormElement, files: readonly File[]): void => {
    const held = waiting.get(form);
    if (held !== undefined) for (const file of files) held.names.add(fitPlainName(plainName(file.name)));
    else {
      const observer = new MutationObserver(() => check(form));
      observer.observe(form, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });
      waiting.set(form, {
        names: new Set(files.map(file => fitPlainName(plainName(file.name)))),
        observer,
        giveUp: setTimeout(() => release(form), GIVE_UP_MS),
      });
    }
    setTimeout(() => check(form), SETTLE_MS);
  };

  const onFiles = (event: Event): void => {
    const form = composerOf(event.target);
    const files = filesOf(event);
    if (form !== null && files.length > 0) wait(form, files);
  };

  /** Voice mode draws no Send, so a bare Enter in the text field sends on every device (touch included). */
  const onEnter = (event: Event): void => {
    const key = event as KeyboardEvent;
    const field = key.target;
    const form = composerOf(field);
    if (form === null || !(field instanceof HTMLTextAreaElement) || key.key !== 'Enter') return;
    // Shift (a line break), Alt, a composition in progress, or an open completion list (Enter picks a row) keep Enter's own meaning.
    if (key.shiftKey || key.altKey || key.isComposing || field.getAttribute('aria-expanded') === 'true') return;
    const send = form.querySelector('[data-composer-send]');
    if (!(send instanceof HTMLButtonElement) || send.disabled) return;
    // Taken here, so the composer's own Enter handler (which would send again on a desktop keyboard) never sees it.
    key.preventDefault();
    key.stopPropagation();
    form.requestSubmit();
  };

  const events = ['paste', 'drop', 'change'] as const;
  for (const name of events) page.addEventListener(name, onFiles, true);
  page.addEventListener('keydown', onEnter, true);
  return () => {
    page.removeEventListener('keydown', onEnter, true);
    for (const name of events) page.removeEventListener(name, onFiles, true);
    for (const form of [...waiting.keys()]) release(form);
  };
}
