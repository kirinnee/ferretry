/**
 * Settings › Dictation › Cleanup style: what hosted clean-up (Groq, Cerebras) does to a take, as PROMPTS
 * the owner can edit, stored in the machine's `voice.yaml` so they follow the machine, not this browser.
 *
 * Whatever the prompt says, the daemon wraps it in a fixed guard it cannot remove: only the dictated
 * text is corrected, never answered, and the conversation is read-only reference. This screen says so
 * where the prompt is edited, because an editable prompt reads like total control and is not.
 *
 * No autofocus, 44 px targets. A prompt is saved with its own button — never per keystroke, since every
 * save rewrites a file on the machine.
 */

import { useEffect, useState } from 'react';
import { type KeptDraft, useKeptDraft } from '../../hooks/use-kept-draft.ts';
import {
  ChoiceCards,
  cn,
  Segmented,
  SettingGroup,
  SettingRow,
  SettingSaveBar,
  SettingSwitch,
} from '../../shell-voice.ts';
import type { DaemonConnection } from '../../shell-voice.ts';
import {
  DEFAULT_VOICE_CLEANUP_PROMPTS,
  type EditableCleanupStyle,
  MAX_CONVERSATION_MESSAGES,
  MAX_VOICE_PROMPT_CHARS,
  promptFor,
  type VoiceCleanupPatch,
} from '../../lib/stt/voice-cleanup.ts';
import { Textarea } from '../../shell-voice.ts';
import { ChangedElsewhereNote } from './changed-elsewhere.tsx';
import './voice-settings.css';
import {
  type MachineVoiceCleanup,
  useMachineVoiceCleanup,
  type VoiceCleanupSave,
} from './use-machine-voice-cleanup.ts';

const CLEANUP_STYLES = [
  { id: 'off', label: 'Off', hint: 'Nothing is sent for clean-up.' },
  { id: 'fix', label: 'Fix mistakes only', hint: 'Transcription errors, punctuation and casing. Your wording stays.' },
  { id: 'polish', label: 'Polish', hint: 'Rewritten into clear, well-formed sentences with the same meaning.' },
] as const;

export const CLEANUP_GUARD_EXPLANATION =
  'Whatever the prompt says, only the text you dictated is corrected. It is never answered, nothing from the conversation is added to it or merged into it, and if the reply drifts from what you said your raw words are kept instead.';

export const CONVERSATION_CONTEXT_EXPLANATION =
  'Sends the latest messages of this conversation to the provider as read-only reference, so names and terms are spelled the way the conversation spells them. They are never added to your dictation.';

/** Shown before Apply, so choosing a hosted style is never also the act of sending text to a provider. */
export const CLEANUP_HOSTED_ON_EXPLANATION =
  'Applying this turns hosted clean-up ON for every device paired to this machine: after each dictation the text you dictated (and, if conversation context is on, the latest messages) is sent to the provider you chose under Dictation › Correction provider. Text that has been sent cannot be unsent.';

const CLEANUP_STYLE_STAGED_EXPLANATION = 'Not saved yet: nothing changes on this machine until you press Apply.';

export const CLEANUP_OFF_EXPLANATION =
  'Hosted clean-up is off: dictation is inserted as transcribed and nothing is sent.';

/** A prompt is saved trimmed, so a trailing newline the machine dropped is not an edit still open. */
const samePrompt = (a: string, b: string): boolean => a.trim() === b.trim();

/** The counts offered; the person's own count (any whole number up to the limit) is shown too, never hidden. */
const MESSAGE_COUNTS = [1, 2, 3, 5, MAX_CONVERSATION_MESSAGES] as const;

const isPresetCount = (count: number): boolean => (MESSAGE_COUNTS as readonly number[]).includes(count);

/**
 * How many messages to include: a CHOICE, so it saves at once like the switch above it (never typed into a box that saves on blur).
 * `custom` is the last count that was not one of the usual choices: it stays on offer after a usual choice is saved, so going back to it restores it.
 */
function MessageCountField({
  saved,
  custom,
  busy,
  onSave,
}: {
  readonly saved: number;
  readonly custom: number | null;
  readonly busy: boolean;
  onSave(patch: VoiceCleanupPatch): void;
}) {
  const counts = [...new Set<number>([...MESSAGE_COUNTS, ...(custom === null ? [] : [custom]), saved])].sort(
    (a, b) => a - b,
  );
  return (
    <SettingRow
      name="Latest messages to include"
      hint="How much of the conversation to send"
      wide
      control={() => (
        <Segmented
          label="Latest messages to include"
          value={String(saved)}
          disabled={busy}
          options={counts.map(count => ({ id: String(count), label: String(count) }))}
          onChange={next => onSave({ conversationMessages: Number(next) })}
        />
      )}
    />
  );
}

function PromptEditor({
  style,
  saved,
  prompt,
  busy,
  error,
  note,
  onSave,
  onUndo,
}: {
  readonly style: EditableCleanupStyle;
  readonly saved: string;
  /** The draft, held by the view and not by this editor: Apply changes the style (this editor is swapped or hidden), and a draft held here would go with it. */
  readonly prompt: KeptDraft<string>;
  readonly busy: boolean;
  /** Why the last save of THIS prompt failed, shown on its own bar. */
  readonly error: string | null;
  /** A held (not yet in effect) save of this prompt. */
  readonly note: string | null;
  onSave(patch: VoiceCleanupPatch): Promise<VoiceCleanupSave>;
  /** The draft was put back: the refusal of the save it belonged to goes with it. */
  readonly onUndo: () => void;
}) {
  const draft = prompt.value;
  const fallback = DEFAULT_VOICE_CLEANUP_PROMPTS[style];
  const edited = saved !== fallback;
  const id = `stt-cleanup-prompt-${style}`;
  // The prompt is a VALUE, so it is a form of its own: one Save bar says what state it is in; Reset to default is an action beside it.
  return (
    <SettingGroup
      label="Clean-up prompt"
      saves="on-save"
      foot={
        <SettingSaveBar
          dirty={draft.trim() !== saved}
          saving={busy}
          error={error}
          blocked={draft.trim() === ''}
          saveLabel="Save prompt"
          discardLabel="Undo edits"
          onSave={() => onSave({ prompts: { [style]: draft } })}
          onDiscard={() => {
            prompt.reload();
            onUndo();
          }}
        >
          <button
            type="button"
            disabled={busy || (!edited && draft === fallback)}
            onClick={() => {
              // The box is emptied only once the machine has taken the reset: a refused (or held) write leaves what was typed.
              if (!edited) {
                prompt.set(fallback);
                return;
              }
              void onSave({ prompts: { [style]: null } }).then(result => {
                if (result.kind === 'applied') prompt.set(fallback);
              });
            }}
            className="min-h-[44px] rounded-control border border-border-strong bg-surface-2 px-control-x text-ui text-fg disabled:text-muted disabled:opacity-60"
          >
            Reset to default
          </button>
        </SettingSaveBar>
      }
    >
      <li className="fy-vs-body" data-setting-row="Prompt">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={id} className="text-ui font-semibold">
            Prompt
          </label>
          {edited && (
            <span className="rounded-control border border-border-strong px-2 text-meta text-muted">Edited</span>
          )}
        </div>
        <Textarea
          id={id}
          className="min-h-[44px] w-full max-w-[44rem]"
          rows={5}
          spellCheck
          maxLength={MAX_VOICE_PROMPT_CHARS}
          value={draft}
          onChange={event => prompt.set(event.target.value)}
        />
        {prompt.changedElsewhere ? (
          <ChangedElsewhereNote field={`voice-prompt-${style}`} onReload={prompt.reload} />
        ) : null}
      </li>
      <li className="fy-vs-body" data-cleanup-guard="">
        <p className="fy-vs-note">{CLEANUP_GUARD_EXPLANATION}</p>
      </li>
      {note === null ? null : <OutcomeNote tone="warn" words={note} />}
    </SettingGroup>
  );
}

/** What a save said, on the group that made it (never under another group). */
function OutcomeNote({ tone, words }: { readonly tone: 'warn' | 'err'; readonly words: string }) {
  return (
    <li className="fy-vs-body">
      <p role="status" data-cleanup-outcome="" className={cn('fy-vs-note', tone === 'err' ? 'text-err' : 'text-warn')}>
        {words}
      </p>
    </li>
  );
}

type SavePlace = 'style' | 'prompt' | 'context';

function VoiceCleanupView({ state }: { readonly state: MachineVoiceCleanup }) {
  const { cleanup, save } = state;
  // The last count the MACHINE held that was not one of the usual choices: kept while this page is open, so it stays on offer after a
  // usual choice is saved. Only a read machine counts: the fallback shown while it is unread or unreadable is nobody's choice.
  const heldCustom = state.loaded && !isPresetCount(cleanup.conversationMessages) ? cleanup.conversationMessages : null;
  const [customCount, setCustomCount] = useState<number | null>(heldCustom);
  if (heldCustom !== null && heldCustom !== customCount) setCustomCount(heldCustom);
  const [busy, setBusy] = useState(false);
  // What the last save said, kept with the place that made it: a failure shows on THAT bar, not at the foot of the page.
  const [outcomes, setOutcomes] = useState<Readonly<Partial<Record<SavePlace, VoiceCleanupSave>>>>({});
  // A held outcome is about the change that waited: when the file stops waiting it is dropped, so it cannot come back for somebody else's.
  const waitingNow = state.waiting !== null;
  useEffect(() => {
    if (!waitingNow)
      setOutcomes(known => (Object.values(known).some(outcome => outcome?.kind === 'pending') ? {} : known));
  }, [waitingNow]);
  const commitFrom =
    (place: SavePlace) =>
    async (patch: VoiceCleanupPatch): Promise<VoiceCleanupSave> => {
      setBusy(true);
      setOutcomes({});
      const result = await save(patch);
      setOutcomes({ [place]: result });
      setBusy(false);
      return result;
    };
  // Discarding what a refused save was about also drops the refusal: a clean bar must not keep a red sentence nobody can clear.
  const clearOutcome = (place: SavePlace): void =>
    setOutcomes(known => Object.fromEntries(Object.entries(known).filter(([each]) => each !== place)));
  const commit = commitFrom('context');
  const style = cleanup.style;
  // The prompt drafts live HERE, one per editable style, so applying a different style (or turning clean-up off) never throws
  // away what was typed into the prompt that goes away.
  const drafts = {
    fix: useKeptDraft(promptFor(cleanup, 'fix'), samePrompt),
    polish: useKeptDraft(promptFor(cleanup, 'polish'), samePrompt),
  } as const;
  const outcomeOf = (place: SavePlace): VoiceCleanupSave | null => outcomes[place] ?? null;
  const failed = (place: SavePlace): string | null => {
    const outcome = outcomeOf(place);
    return outcome?.kind === 'refused' ? outcome.message : null;
  };
  // A held outcome counts only while the file still waits: read again after a confirm or a discard made elsewhere, its words go.
  const held = (place: SavePlace): string | null => {
    const outcome = outcomeOf(place);
    return outcome?.kind === 'pending' && state.waiting !== null ? outcome.message : null;
  };
  // The choice is STAGED: the cards' arrow keys move AND select, so a write per selection would let a stray key
  // press turn hosted clean-up on for every device. Only an explicit Apply writes.
  const [staged, setStaged] = useState<typeof style | null>(null);
  const pending = staged !== null && staged !== style ? staged : null;
  const applyStyle = (next: typeof style): void => {
    void commitFrom('style')({ style: next }).then(result => {
      if (result.kind === 'applied') setStaged(null);
    });
  };
  return (
    <div data-voice-cleanup="">
      {/* Filed in Audio · machine: where it is kept is said once, in one plain line, at the top. */}
      <p className="fy-vs-note" data-voice-cleanup-shared="">
        Shared by every device.
      </p>
      {/* While voice.yaml holds a change for the owner, what is shown below is what is SAVED, not what is in effect. */}
      {state.waiting === null ? null : (
        <p role="status" className="fy-vs-note text-warn" data-voice-cleanup-waiting="">
          {state.waiting}
        </p>
      )}
      {state.readProblem === null ? null : (
        <p role="status" className="fy-vs-note text-warn" data-voice-cleanup-read-problem="">
          {state.readProblem}
        </p>
      )}
      <SettingGroup
        label="Clean-up style"
        saves="on-save"
        foot={
          // A style is staged (a stray arrow key must never turn hosted clean-up on), so it is saved by a Save bar like a value.
          <SettingSaveBar
            dirty={pending !== null}
            saving={busy}
            error={failed('style')}
            saveLabel="Apply"
            discardLabel="Cancel"
            marks={pending === null ? {} : { 'data-cleanup-staged': '' }}
            onSave={() => {
              if (pending !== null) applyStyle(pending);
            }}
            onDiscard={() => {
              setStaged(null);
              clearOutcome('style');
            }}
          />
        }
      >
        <li className="fy-vs-body" data-setting-row="Clean-up style">
          <p className="fy-vs-note">
            Prompts are saved on this machine (<code>voice.yaml</code>) and shared by every device paired to it.
          </p>
          <ChoiceCards
            label="Cleanup style"
            value={pending ?? style}
            disabled={busy}
            onChange={id => setStaged(id as typeof style)}
            options={CLEANUP_STYLES.map(option => ({ id: option.id, title: option.label, line: option.hint }))}
          />
          {pending !== null && (
            <p className="fy-vs-note" role="status" data-cleanup-staged-note="">
              {CLEANUP_STYLE_STAGED_EXPLANATION}{' '}
              {style === 'off' && pending !== 'off' ? CLEANUP_HOSTED_ON_EXPLANATION : null}
            </p>
          )}
        </li>
        {style === 'off' ? (
          <li className="fy-vs-body">
            <p className="fy-vs-note">{CLEANUP_OFF_EXPLANATION}</p>
          </li>
        ) : null}
        {held('style') === null ? null : <OutcomeNote tone="warn" words={held('style') as string} />}
      </SettingGroup>
      {style === 'off' ? null : (
        <PromptEditor
          style={style}
          saved={promptFor(cleanup, style)}
          prompt={drafts[style]}
          busy={busy}
          error={failed('prompt')}
          note={held('prompt')}
          onSave={commitFrom('prompt')}
          onUndo={() => clearOutcome('prompt')}
        />
      )}
      <SettingGroup label="Conversation context" saves="now">
        <SettingRow
          name="Use the conversation for context"
          hint="Spell names the way the conversation does"
          explanation={CONVERSATION_CONTEXT_EXPLANATION}
          control={labelId => (
            <SettingSwitch
              checked={cleanup.useConversation}
              disabled={busy}
              labelledBy={labelId}
              onChange={next => void commit({ useConversation: next })}
            />
          )}
        />
        {cleanup.useConversation && (
          <MessageCountField
            saved={cleanup.conversationMessages}
            custom={state.loaded ? customCount : null}
            busy={busy}
            onSave={patch => void commit(patch)}
          />
        )}
        {outcomeOf('context') === null || outcomeOf('context')?.kind === 'applied' ? null : (
          <OutcomeNote
            tone={outcomeOf('context')?.kind === 'refused' ? 'err' : 'warn'}
            words={(outcomeOf('context') as { message: string }).message}
          />
        )}
      </SettingGroup>
    </div>
  );
}

function ConnectedVoiceCleanup({ daemon }: { readonly daemon: DaemonConnection | undefined }) {
  const state = useMachineVoiceCleanup(daemon);
  return daemon === undefined ? null : <VoiceCleanupView state={state} />;
}

/** The section: an injected state (tests, harness) or the machine's own, read through the app's client pool. */
export function VoiceCleanupSettings({
  daemon,
  state,
}: {
  readonly daemon?: DaemonConnection | undefined;
  readonly state?: MachineVoiceCleanup | undefined;
}) {
  return state === undefined ? <ConnectedVoiceCleanup daemon={daemon} /> : <VoiceCleanupView state={state} />;
}
