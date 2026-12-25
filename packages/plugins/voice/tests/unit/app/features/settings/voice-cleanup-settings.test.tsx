import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import '../../../../support/app/dom.ts';
import { afterEach, describe, expect, it } from 'bun:test';
import { DEFAULT_VOICE_CLEANUP_PROMPTS } from '../../../../../contract/index.ts';
import type {
  MachineVoiceCleanup,
  VoiceCleanupSave,
} from '../../../../../app/features/settings/use-machine-voice-cleanup.ts';
import {
  CLEANUP_GUARD_EXPLANATION,
  CLEANUP_HOSTED_ON_EXPLANATION,
  CLEANUP_OFF_EXPLANATION,
  CONVERSATION_CONTEXT_EXPLANATION,
  VoiceCleanupSettings,
} from '../../../../../app/features/settings/voice-cleanup-settings.tsx';
import {
  DEFAULT_VOICE_CLEANUP,
  type VoiceCleanup,
  type VoiceCleanupPatch,
} from '../../../../../app/lib/stt/voice-cleanup.ts';
import { interact, type Mounted, mount, must } from '../../../../support/app/dom.ts';
import { alpha } from '../config-files/config-files-support.ts';

let shown: Mounted | null = null;
afterEach(async () => {
  await shown?.unmount();
  shown = null;
});

const areaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

const fakeState = (
  cleanup: VoiceCleanup,
  answer: VoiceCleanupSave = { kind: 'applied' },
): { state: MachineVoiceCleanup; saved: VoiceCleanupPatch[] } => {
  const saved: VoiceCleanupPatch[] = [];
  return {
    saved,
    state: {
      cleanup,
      loaded: true,
      waiting: null,
      readProblem: null,
      save: async patch => {
        saved.push(patch);
        return answer;
      },
    },
  };
};

const show = async (state: MachineVoiceCleanup): Promise<HTMLElement> => {
  shown = await mount(<VoiceCleanupSettings state={state} />);
  return shown.container;
};

const button = (container: HTMLElement, text: string): HTMLButtonElement =>
  must(
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.textContent ?? '').includes(text)) ??
      null,
    `the ${text} button`,
  );

const radioFor = (container: HTMLElement, label: string): HTMLInputElement =>
  must(
    [...container.querySelectorAll('label')]
      .find(l => (l.textContent ?? '').includes(label))
      ?.querySelector<HTMLInputElement>('input[type="radio"]') ?? null,
    `the ${label} radio`,
  );

const typeInto = async (element: HTMLTextAreaElement | HTMLInputElement, text: string): Promise<void> => {
  await interact(() => {
    (element instanceof HTMLTextAreaElement ? areaSetter : inputSetter)?.call(element, text);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('<VoiceCleanupSettings>', () => {
  it('shows the three styles, the default prompt and says the guard is always on', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    expect(radioFor(c, 'Fix mistakes only').checked).toBe(true);
    expect(radioFor(c, 'Polish').checked).toBe(false);
    expect(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt').value).toBe(
      DEFAULT_VOICE_CLEANUP_PROMPTS.fix,
    );
    for (const info of c.querySelectorAll<HTMLButtonElement>('[data-setting-info]')) await interact(() => info.click());
    expect(c.textContent).toContain(CLEANUP_GUARD_EXPLANATION);
    expect(c.textContent).toContain(CONVERSATION_CONTEXT_EXPLANATION);
    expect(c.textContent).not.toContain('Edited');
    expect(button(c, 'Reset to default').disabled).toBe(true);
    expect(button(c, 'Save prompt').disabled).toBe(true);
  });

  it('stages a chosen style and writes it to the machine only on Apply', async () => {
    const { state, saved } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    await interact(() => radioFor(c, 'Polish').click());
    expect(saved).toEqual([]);
    expect(radioFor(c, 'Polish').checked).toBe(true);
    await interact(() => button(c, 'Apply').click());
    expect(saved).toEqual([{ style: 'polish' }]);
  });

  it('arrow-key navigation off Off writes nothing and says what hosted clean-up does before Apply', async () => {
    const { state, saved } = fakeState({ ...DEFAULT_VOICE_CLEANUP, style: 'off' });
    const c = await show(state);
    const press = (key: string) =>
      interact(() => {
        radioFor(c, key === 'Enter' ? 'Fix mistakes only' : 'Off').dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      });
    // An arrow only moves the focus; Enter chooses the card it is on.
    await press('ArrowRight');
    expect(radioFor(c, 'Off').checked).toBe(true);
    expect(radioFor(c, 'Fix mistakes only').checked).toBe(false);
    expect(document.activeElement).toBe(radioFor(c, 'Fix mistakes only'));
    expect(c.textContent).not.toContain(CLEANUP_HOSTED_ON_EXPLANATION);
    await press('Enter');
    expect(radioFor(c, 'Fix mistakes only').checked).toBe(true);
    expect(saved).toEqual([]);
    expect(c.textContent).toContain(CLEANUP_HOSTED_ON_EXPLANATION);
    await interact(() => button(c, 'Cancel').click());
    expect(radioFor(c, 'Off').checked).toBe(true);
    expect(saved).toEqual([]);
    expect(c.querySelector('[data-cleanup-staged]')).toBeNull();
  });

  it('hides the prompt editor when cleanup is off and says nothing is sent', async () => {
    const { state } = fakeState({ ...DEFAULT_VOICE_CLEANUP, style: 'off' });
    const c = await show(state);
    expect(c.querySelector('textarea')).toBeNull();
    expect(c.textContent).toContain(CLEANUP_OFF_EXPLANATION);
  });

  it('saves an edited prompt only on its button', async () => {
    const { state, saved } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt');
    await typeInto(area, 'Fix it my way');
    expect(saved).toEqual([]);
    await interact(() => button(c, 'Save prompt').click());
    expect(saved).toEqual([{ prompts: { fix: 'Fix it my way' } }]);
  });

  it('marks an edited prompt and resets it to the default', async () => {
    const { state, saved } = fakeState({ ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'mine' } });
    const c = await show(state);
    expect(c.textContent).toContain('Edited');
    expect(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt').value).toBe('mine');
    await interact(() => button(c, 'Reset to default').click());
    expect(saved).toEqual([{ prompts: { fix: null } }]);
    expect(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt').value).toBe(
      DEFAULT_VOICE_CLEANUP_PROMPTS.fix,
    );
  });

  it('puts the default back in the box, without saving, when the draft was unsaved', async () => {
    const { state, saved } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt');
    await typeInto(area, 'half typed');
    await interact(() => button(c, 'Reset to default').click());
    expect(saved).toEqual([]);
    expect(area.value).toBe(DEFAULT_VOICE_CLEANUP_PROMPTS.fix);
  });

  it('keeps a prompt typed and not saved through Apply to another style and back', async () => {
    const { state, saved } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    await typeInto(
      must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'the fix prompt'),
      'My half-typed fix prompt',
    );
    await interact(() => radioFor(c, 'Polish').click());
    await interact(() => button(c, 'Apply').click());
    expect(saved).toEqual([{ style: 'polish' }]);
    await shown?.render(
      <VoiceCleanupSettings state={fakeState({ ...DEFAULT_VOICE_CLEANUP, style: 'polish' }).state} />,
    );
    expect(c.querySelector('#stt-cleanup-prompt-polish'), 'the polish prompt is the one drawn').not.toBeNull();
    await interact(() => radioFor(c, 'Fix mistakes only').click());
    await interact(() => button(c, 'Apply').click());
    await shown?.render(<VoiceCleanupSettings state={fakeState(DEFAULT_VOICE_CLEANUP).state} />);
    expect(
      must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'the fix prompt again').value,
      'the draft came back with its style',
    ).toBe('My half-typed fix prompt');
  });

  it('keeps what was typed when the machine refuses a reset to the default, and says why', async () => {
    const { state, saved } = fakeState(
      { ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'Saved wording' } },
      { kind: 'refused', message: 'The machine refused this.' },
    );
    const c = await show(state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'the fix prompt');
    await typeInto(area, 'Typed over the saved wording');
    await interact(() => button(c, 'Reset to default').click());
    await interact(async () => {
      await Promise.resolve();
    });
    expect(saved, 'the reset was asked for').toEqual([{ prompts: { fix: null } }]);
    expect(area.value, 'a refused reset leaves the draft').toBe('Typed over the saved wording');
    expect(c.textContent, 'the refusal is said').toContain('The machine refused this.');
  });
  it('will not save a blank prompt', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(state);
    await typeInto(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt'), '   ');
    expect(button(c, 'Save prompt').disabled).toBe(true);
  });

  it('edits the polish prompt on its own', async () => {
    const { state } = fakeState({ ...DEFAULT_VOICE_CLEANUP, style: 'polish' });
    const c = await show(state);
    expect(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-polish'), 'prompt').value).toBe(
      DEFAULT_VOICE_CLEANUP_PROMPTS.polish,
    );
  });

  it('toggles the conversation context and shows the count only while it is on', async () => {
    const off = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(off.state);
    expect(c.querySelector('#stt-cleanup-messages')).toBeNull();
    const toggle = c.querySelector<HTMLButtonElement>('button[role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    await interact(() => toggle?.click());
    expect(off.saved).toEqual([{ useConversation: true }]);

    const on = fakeState({ ...DEFAULT_VOICE_CLEANUP, useConversation: true, conversationMessages: 6 });
    await shown?.render(<VoiceCleanupSettings state={on.state} />);
    // The count is a CHOICE (it saves at once, like the switch): the saved 6 is offered beside the usual counts and is the one picked.
    const radios = [
      ...c.querySelectorAll<HTMLInputElement>('[role="radiogroup"][aria-label="Latest messages to include"] input'),
    ];
    expect(radios.map(radio => radio.value)).toEqual(['1', '2', '3', '5', '6', '10']);
    expect(radios.find(radio => radio.checked)?.value).toBe('6');
    expect(c.querySelector('#stt-cleanup-messages')).toBeNull();
    await interact(() => radios.find(radio => radio.value === '10')?.click());
    expect(on.saved).toEqual([{ conversationMessages: 10 }]);
  });

  it('keeps the last custom count after a preset is saved, and restores it when it is picked again (V-B44)', async () => {
    const countRadios = (c: HTMLElement): HTMLInputElement[] => [
      ...c.querySelectorAll<HTMLInputElement>('[role="radiogroup"][aria-label="Latest messages to include"] input'),
    ];
    const held = (count: number): VoiceCleanup => ({
      ...DEFAULT_VOICE_CLEANUP,
      useConversation: true,
      conversationMessages: count,
    });
    const first = fakeState(held(6));
    const c = await show(first.state);
    expect(countRadios(c).map(radio => radio.value)).toEqual(['1', '2', '3', '5', '6', '10']);

    // The person picks the preset 5; the machine now holds 5 — the 6 they had is still on offer.
    await interact(() =>
      countRadios(c)
        .find(radio => radio.value === '5')
        ?.click(),
    );
    expect(first.saved).toEqual([{ conversationMessages: 5 }]);
    const second = fakeState(held(5));
    await shown?.render(<VoiceCleanupSettings state={second.state} />);
    expect(countRadios(c).map(radio => radio.value)).toEqual(['1', '2', '3', '5', '6', '10']);
    expect(countRadios(c).find(radio => radio.checked)?.value).toBe('5');

    // Going back to it saves the 6 again.
    await interact(() =>
      countRadios(c)
        .find(radio => radio.value === '6')
        ?.click(),
    );
    expect(second.saved).toEqual([{ conversationMessages: 6 }]);
  });

  describe('the remembered custom count comes only from what the machine held (V-B44)', () => {
    const countRadios = (c: HTMLElement): HTMLInputElement[] => [
      ...c.querySelectorAll<HTMLInputElement>('[role="radiogroup"][aria-label="Latest messages to include"] input'),
    ];
    const held = (count: number): VoiceCleanup => ({
      ...DEFAULT_VOICE_CLEANUP,
      useConversation: true,
      conversationMessages: count,
    });
    /** The machine not read (or unreadable): the app shows the fallback defaults, as the hook does. */
    const unread = (): MachineVoiceCleanup => ({
      ...fakeState({ ...DEFAULT_VOICE_CLEANUP, useConversation: true }).state,
      loaded: false,
    });

    it('offers no count the machine never held: a preset-only machine saved at 5 shows no fallback chip', async () => {
      const c = await show(unread());
      await shown?.render(<VoiceCleanupSettings state={fakeState(held(5)).state} />);
      expect(countRadios(c).map(radio => radio.value)).toEqual(['1', '2', '3', '5', '10']);
      expect(countRadios(c).find(radio => radio.checked)?.value).toBe('5');
    });

    it('keeps the remembered count through a failed read, and still offers it once the read recovers', async () => {
      const first = fakeState(held(6));
      const c = await show(first.state);
      await interact(() =>
        countRadios(c)
          .find(radio => radio.value === '5')
          ?.click(),
      );
      expect(first.saved).toEqual([{ conversationMessages: 5 }]);
      await shown?.render(<VoiceCleanupSettings state={fakeState(held(5)).state} />);
      // The refresh fails: the fallback shows while unread, then the read recovers at 5.
      await shown?.render(<VoiceCleanupSettings state={unread()} />);
      // Unread, the row shows only the usual choices and the fallback, never a seventh chip.
      expect(countRadios(c).map(radio => radio.value)).toEqual(['1', '2', '3', '5', '8', '10']);
      const recovered = fakeState(held(5));
      await shown?.render(<VoiceCleanupSettings state={recovered.state} />);
      expect(countRadios(c).map(radio => radio.value)).toEqual(['1', '2', '3', '5', '6', '10']);
      await interact(() =>
        countRadios(c)
          .find(radio => radio.value === '6')
          ?.click(),
      );
      expect(recovered.saved).toEqual([{ conversationMessages: 6 }]);
    });
  });

  it('keeps a prompt being typed when the machine’s copy is read again, and offers the new one', async () => {
    const first = fakeState({ ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'before' } });
    const c = await show(first.state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt');
    await typeInto(area, 'half typed');

    // The same value read again — the background re-read every config event causes — changes nothing.
    await shown?.render(
      <VoiceCleanupSettings state={fakeState({ ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'before' } }).state} />,
    );
    expect(area.value).toBe('half typed');
    expect(c.querySelector('[data-changed-elsewhere]')).toBeNull();

    // Another device saved a different prompt: the typing stays, and loading theirs is one press.
    await shown?.render(
      <VoiceCleanupSettings state={fakeState({ ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'theirs' } }).state} />,
    );
    expect(area.value).toBe('half typed');
    expect(c.querySelector('[data-changed-elsewhere="voice-prompt-fix"]')).not.toBeNull();
    await interact(() => c.querySelector<HTMLButtonElement>('[data-changed-elsewhere-reload]')?.click());
    expect(area.value).toBe('theirs');
  });

  it('ends the edit when its own save lands, with no "changed elsewhere"', async () => {
    const before = fakeState(DEFAULT_VOICE_CLEANUP);
    const c = await show(before.state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt');
    await typeInto(area, 'Mine now');
    await interact(() => button(c, 'Save prompt').click());
    await shown?.render(
      <VoiceCleanupSettings state={fakeState({ ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'Mine now' } }).state} />,
    );
    expect(area.value).toBe('Mine now');
    expect(c.querySelector('[data-changed-elsewhere]')).toBeNull();
    expect(button(c, 'Save prompt').disabled).toBe(true);
  });

  it('says so when an edit is held for confirmation or refused', async () => {
    const held = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'pending', message: 'Saved, but not in effect yet.' });
    const c = await show(held.state);
    await interact(() => c.querySelector<HTMLButtonElement>('button[role="switch"]')?.click());
    await interact(async () => {
      await Promise.resolve();
    });
    expect(c.querySelector('[data-cleanup-outcome]')?.textContent).toBe('Saved, but not in effect yet.');

    const refused = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'refused', message: 'Nope.' });
    await shown?.render(<VoiceCleanupSettings state={refused.state} />);
    await interact(() => c.querySelector<HTMLButtonElement>('button[role="switch"]')?.click());
    await interact(async () => {
      await Promise.resolve();
    });
    expect(c.querySelector('[data-cleanup-outcome]')?.textContent).toBe('Nope.');
  });

  it('renders nothing connected without a machine', async () => {
    shown = await mount(<VoiceCleanupSettings />);
    expect(shown.container.querySelector('[data-voice-cleanup]')).toBeNull();
  });

  it('keeps the daemon prop optional for the connected form', async () => {
    shown = await mount(<VoiceCleanupSettings daemon={alpha} state={undefined} />);
    expect(shown).not.toBeNull();
  });
});

describe('Voice clean-up is filed in Audio · machine and says so in one plain line', () => {
  it('opens with "Shared by every device."', async () => {
    const container = await show(fakeState(DEFAULT_VOICE_CLEANUP).state);
    expect(container.querySelector('[data-voice-cleanup-shared]')?.textContent).toBe('Shared by every device.');
  });
});

describe('a held outcome of this page goes when the file no longer waits (a confirm or a discard made elsewhere)', () => {
  it('the words under the style stay while the file waits, and go when it is read again as not waiting', async () => {
    const held = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'pending', message: 'A change is waiting: x.' });
    const waiting = { ...held.state, waiting: HELD_SAVE_WORDS };
    const c = await show(waiting);
    await interact(() => radioFor(c, 'Polish').click());
    await interact(() => button(c, 'Apply').click());
    await interact(async () => {
      await Promise.resolve();
    });
    expect(c.querySelector('[data-cleanup-outcome]')?.textContent).toBe('A change is waiting: x.');
    // The kernel's frame, a re-read: the file no longer waits.
    await shown?.render(<VoiceCleanupSettings state={{ ...waiting, waiting: null }} />);
    expect(c.querySelector('[data-cleanup-outcome]')).toBeNull();
    // Later SOMEBODY ELSE's change waits: the old words do not come back for it.
    await shown?.render(<VoiceCleanupSettings state={{ ...waiting, waiting: HELD_SAVE_WORDS }} />);
    expect(c.querySelector('[data-cleanup-outcome]')).toBeNull();
  });
});

describe('while voice.yaml holds a change for the owner', () => {
  it('says so in the shared held words at the top, and a read problem on its own line', async () => {
    const base = fakeState(DEFAULT_VOICE_CLEANUP).state;
    const container = await show({
      ...base,
      waiting: HELD_SAVE_WORDS,
      readProblem: 'Could not read voice.yaml: network',
    });
    expect(container.querySelector('[data-voice-cleanup-waiting]')?.textContent).toBe(HELD_SAVE_WORDS);
    expect(container.querySelector('[data-voice-cleanup-read-problem]')?.textContent).toContain('network');
    const quiet = await show(base);
    expect(quiet.querySelector('[data-voice-cleanup-waiting]')).toBeNull();
    expect(quiet.querySelector('[data-voice-cleanup-read-problem]')).toBeNull();
  });
});

describe('Cancel and Undo after a refused save clear the refusal from that bar', () => {
  const bar = (container: HTMLElement, buttonText: string): HTMLElement =>
    must(button(container, buttonText).closest<HTMLElement>('[data-setting-savebar]'), `the bar of ${buttonText}`);
  const settleAll = async (): Promise<void> => {
    await interact(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  };

  it('the style bar: Cancel after a refused Apply puts the bar back to nothing to save', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'refused', message: 'The machine refused this.' });
    const c = await show(state);
    await interact(() => radioFor(c, 'Polish').click());
    await interact(() => button(c, 'Apply').click());
    await settleAll();
    expect(bar(c, 'Cancel').dataset.state, 'the refusal is on the bar while the choice waits').toBe('failed');
    await interact(() => button(c, 'Cancel').click());
    expect(bar(c, 'Apply').dataset.state).toBe('clean');
    expect(c.textContent).not.toContain('The machine refused this.');
  });

  it('the prompt bar: Undo edits after a refused Save prompt puts the bar back to nothing to save', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'refused', message: 'The machine refused this.' });
    const c = await show(state);
    await typeInto(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt'), 'Fix it my way');
    await interact(() => button(c, 'Save prompt').click());
    await settleAll();
    expect(bar(c, 'Save prompt').dataset.state).toBe('failed');
    await interact(() => button(c, 'Undo edits').click());
    expect(bar(c, 'Save prompt').dataset.state).toBe('clean');
    expect(c.textContent).not.toContain('The machine refused this.');
  });

  it('clearing one bar leaves the refusal of the other place alone', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'refused', message: 'The machine refused this.' });
    const c = await show(state);
    await typeInto(must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt'), 'Fix it my way');
    await interact(() => button(c, 'Save prompt').click());
    await settleAll();
    await interact(() => button(c, 'Undo edits').click());
    expect(bar(c, 'Apply').dataset.state, 'the style bar was never pressed').toBe('clean');
  });

  it('a refused Reset to default (nothing unsaved) is cleared by Dismiss', async () => {
    const { state } = fakeState(
      { ...DEFAULT_VOICE_CLEANUP, prompts: { fix: 'Saved wording' } },
      { kind: 'refused', message: 'The machine refused this.' },
    );
    const c = await show(state);
    await interact(() => button(c, 'Reset to default').click());
    await settleAll();
    expect(bar(c, 'Save prompt').dataset.state).toBe('failed');
    await interact(() => button(c, 'Dismiss').click());
    expect(bar(c, 'Save prompt').dataset.state).toBe('clean');
    expect(c.textContent).not.toContain('The machine refused this.');
  });

  it('a refused text typed back by hand (nothing unsaved any more) is cleared by Dismiss', async () => {
    const { state } = fakeState(DEFAULT_VOICE_CLEANUP, { kind: 'refused', message: 'The machine refused this.' });
    const c = await show(state);
    const area = must(c.querySelector<HTMLTextAreaElement>('#stt-cleanup-prompt-fix'), 'prompt');
    await typeInto(area, 'Fix it my way');
    await interact(() => button(c, 'Save prompt').click());
    await settleAll();
    await typeInto(area, DEFAULT_VOICE_CLEANUP_PROMPTS.fix);
    expect(bar(c, 'Save prompt').dataset.state, 'typed back: still the refusal, nothing unsaved').toBe('failed');
    await interact(() => button(c, 'Dismiss').click());
    expect(bar(c, 'Save prompt').dataset.state).toBe('clean');
  });
});
