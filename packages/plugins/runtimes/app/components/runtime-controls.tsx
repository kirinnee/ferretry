/**
 * IN-PLACE MODEL AND REASONING SWITCHES — the two sheet bodies.
 *
 * Ported from the runtime half of kteam `ui/src/components/SessionDetails.tsx`
 * (`RuntimeModelControls`, `RuntimeEffortControls` and their choice lists). kteam
 * deliberately kept ONE implementation and imported it into both the details
 * sheet and the composer runtime bar, so the harness rules could not drift apart.
 * That is why they live in their own module here rather than inside either
 * consumer: `composer-runtime.tsx` takes its sheet bodies as render props, and
 * these are what it is handed.
 *
 * The two surfaces are separate on purpose, because the harnesses answer "change
 * the thinking level" very differently:
 *
 *   - Claude has a real in-session effort command with four persistable levels.
 *     It writes the account's settings and the next turn uses it. Claude does not
 *     echo the level back, so there is no stale-until-evidence spinner: the
 *     persist is confirmed by the command completing, and it is shown as SENT,
 *     never as an observed running value.
 *   - Codex combines model AND reasoning in one native two-stage picker; there is
 *     no reasoning verb. The sheet reads the current model's ordered efforts from
 *     the daemon's catalog, then asks the daemon to drive that native picker.
 *
 * Anything a harness cannot actually do is never rendered as a live control.
 *
 * kteam also carried an "in-session switching is not available for this harness"
 * fallback. `Harness` in the shared protocol is exactly `claude | codex`, so that
 * branch is unreachable here and is deliberately absent rather than kept as dead
 * markup the coverage ledger could never execute.
 *
 * DAEMON SCOPE. The host adapters (`api`, `catalogs`) are each bound to ONE daemon by the shell's per-daemon client, so
 * a same-named session on a second daemon can neither receive this command nor be shown the first daemon's choices:
 * the catalog is read through the store of the daemon the picker is mounted for (`lib/runtime-models.ts`).
 */

import { Check, Terminal } from 'lucide-react';
import {
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  type RuntimeModelCatalog,
  type RuntimeModelChoice,
  requireRuntimeModelCatalogHarness,
  runtimeModelCatalogErrorMessage,
} from '../lib/runtime-models.ts';
import { ActionButton, contextWords, CUSTOM_MODEL_ID, groupByTier, Loading, Spinner } from '@ferretry/app/ui';
import { harnessWords, unsupportedHarnessSentence } from '../../contract/harness-words.ts';
import { callFailure } from '../lib/client.ts';
import type { RuntimeControlApi, RuntimeControlCommand } from '../lib/runtime-switch.ts';
import {
  launchedModel,
  type RuntimePickerPresentation,
  type RuntimeSessionView,
  type RuntimeSwitchLifecycle,
} from '../lib/session-view.ts';
import { cn, TERMINAL_STATUSES } from '../ui.ts';

/**
 * The four persistable levels the installed Claude CLI accepts. `auto` (reset to
 * the model default) and the session-only `max`/`ultracode` aliases are
 * deliberately absent — this surface only offers what persists as a default.
 */
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'] as const;

/**
 * The effort levels a Claude session's model in force takes: what its login's model catalog says
 * that model takes (empty means none) when the login reads one, Claude Code's own levels otherwise —
 * and before the catalog has answered.
 */
export const claudeEffortLevels = (
  catalog: RuntimeModelCatalog | null,
  model: string | undefined,
): readonly string[] => {
  if (catalog?.catalog === undefined) return CLAUDE_EFFORT_LEVELS;
  const choice = catalog.choices.find(entry => entry.value === model);
  return choice === undefined ? CLAUDE_EFFORT_LEVELS : choice.reasoningEfforts.map(effort => effort.value);
};

export type { RuntimeControlCommand };

/** The catalog reader of one daemon. `DaemonRuntimeModelCatalogStore` (bound to that daemon's client) satisfies it;
 *  tests and the harness can supply anything with the same shape. */
export interface RuntimeModelCatalogSource {
  load(sessionId: string): Promise<RuntimeModelCatalog>;
}

/**
 * WHETHER THE PROMPT IS KNOWN TO BE BUSY — never whether it is known to be idle.
 *
 * `promptReady` is optional on the wire and carries THREE answers, not two:
 * `true` is an idle prompt, `false` is a busy one, and ABSENT is a daemon that
 * did not say. Both sheets used to read `=== true`, which folds the third answer
 * into the second and refuses on no evidence. That is not theoretical: the
 * shipping daemon omits the field for idle sessions whose runtime-control POST
 * it then accepts, because it inspects the LIVE PANE at command time — so
 * reading absent as busy disabled controls the daemon would have honoured.
 *
 * The pane inspection is also why deferring is safe rather than reckless. The
 * daemon refuses a genuinely busy pane itself (`paneRefusal` in
 * `session/runtime-control/policy.ts`) and the refusal is surfaced verbatim
 * below, so an unknown prompt costs a round trip and an honest message, while a
 * pre-refusal costs the reader a capability they actually had. Explicit `false`
 * still pre-refuses and says why: that one IS evidence.
 *
 * EXPORTED BECAUSE THE CHIP AND THE SUBMISSION MUST AGREE. `SessionChatPage`
 * decides whether the trigger opens at all and these bodies decide whether a
 * choice can be sent; spelling the same tri-state twice is exactly how a chip
 * that opens onto a sheet that can only refuse — or worse, the reverse — gets
 * built. One predicate, read from both ends, and the rationale lives here.
 *
 * THE TURN WATCHER'S `turnState` WINS WHEN THE DAEMON SENT ONE. `promptReady`
 * is written `false` by every send that starts a turn and nothing writes it back
 * when that turn ends — the daemon's turn watcher owns `turnState` and leaves
 * `promptReady` alone. Read on its own, the stored `false` therefore outlived its
 * turn: after the first message of a session both chips stayed disabled forever,
 * and on a phone, where a disabled button's reason is only a tooltip, tapping
 * "claude-opus-5-5 ⌃" or "default ⌃" did nothing at all. The watcher says
 * `your-turn` the moment the harness is back at its prompt, which is the one
 * state a runtime command can land in; `working` and `needs-input` (a dialog
 * on screen) are both known-busy. Only a session the watcher has not yet
 * spoken for falls back to the stored `promptReady`.
 */
export const isPromptKnownBusy = (state: RuntimeSessionView['state']): boolean =>
  state.turnState === undefined ? state.promptReady === false : state.turnState !== 'your-turn';

const failureMessage = (failure: unknown): string => {
  if (failure instanceof Error) return failure.message;
  const fields = callFailure(failure);
  return typeof fields?.message === 'string' ? fields.message : String(failure);
};

/**
 * Codex's native Terminal picker is the escape hatch, offered exactly when the
 * live catalog cannot answer: it errored, it is empty, the required choice is
 * missing, or the chosen model advertises no reasoning levels.
 */
export const codexPickerFallbackNeeded = (
  catalog: RuntimeModelCatalog | null,
  error: unknown,
  choice?: RuntimeModelChoice,
  requireChoice = false,
): boolean => {
  if (error) return true;
  if (!catalog) return false;
  if (catalog.choices.length === 0) return true;
  if (requireChoice && !choice) return true;
  return choice?.reasoningEfforts.length === 0;
};

/**
 * The lifecycle a sheet body drives so its host's readouts stay honest.
 *
 * DERIVED FROM `composer-runtime.tsx`, not re-declared beside it: that file owns
 * the contract and hands one of these to each sheet body it renders, so a
 * spread — `renderModelControls={lifecycle => <RuntimeModelControls {...lifecycle} … />}`
 * — is the whole wiring, and the two cannot drift. The details sheet supplies
 * only `onClose`, which is why the rest are optional here.
 */
interface RuntimeSwitchCallbacks extends Partial<Omit<RuntimeSwitchLifecycle, 'onClose' | 'open'>> {
  readonly onClose: RuntimeSwitchLifecycle['onClose'];
  /** A model command was accepted (and, for Codex, its level): the host names it on its chip. Not an observation. */
  readonly onModelSent?: (model: string, effort?: string) => void;
  /** A model command is about to be sent: the host names the CHOSEN model on its chip at once, pending until observed. */
  readonly onModelChosen?: (model: string, effort?: string) => void;
}

interface RuntimeControlBase extends RuntimeSwitchCallbacks {
  readonly api: RuntimeControlApi;
  readonly catalogs: RuntimeModelCatalogSource;
  readonly view: RuntimeSessionView;
  /** A token-less origin is read-only and cannot send a runtime command. */
  readonly canControl: boolean;
  /** Codex's native picker lives in the Terminal view. Returns whether the host
   *  actually managed to show it. */
  readonly onOpenTerminal?: () => boolean;
  /** Injected so a test can assert the per-click identity without a real crypto. */
  readonly newRequestId?: () => string;
}

const defaultRequestId = (): string => crypto.randomUUID();

/**
 * The model a picker checks as in force: what the harness last reported, else —
 * before it has said anything — the one the session was LAUNCHED on. The chip
 * reads the same fallback, so the chip and the checked choice always agree.
 */
const runtimeModelInForce = (view: RuntimeSessionView): string | undefined =>
  view.state.observedModel?.trim() || launchedModel(view.config);

/**
 * Reads one session's catalog from the daemon's store, and reports nothing
 * until the answer belongs to the session currently on screen. The request key
 * carries the session id, so a session switch discards the previous session's
 * catalog rather than rendering it under the new one.
 */
function useRuntimeModelCatalog(
  catalogs: RuntimeModelCatalogSource,
  sessionId: string,
  enabled: boolean,
  expectedHarness: RuntimeModelCatalog['harness'],
): { catalog: RuntimeModelCatalog | null; error: unknown } {
  const [catalog, setCatalog] = useState<RuntimeModelCatalog | null>(null);
  const [error, setError] = useState<unknown>(null);
  const requestKey = `${sessionId}\0${expectedHarness}`;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setCatalog(null);
    setError(null);
    setLoadedFor(null);
    void catalogs
      .load(sessionId)
      .then(value => {
        if (cancelled) return;
        setCatalog(requireRuntimeModelCatalogHarness(value, expectedHarness));
        setLoadedFor(requestKey);
      })
      .catch(reason => {
        if (cancelled) return;
        setError(reason);
        setLoadedFor(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [catalogs, enabled, expectedHarness, requestKey, sessionId]);
  return loadedFor === requestKey ? { catalog, error } : { catalog: null, error: null };
}

export interface RuntimeModelControlsProps extends RuntimeControlBase {
  /** The sheet is open. A closed sheet neither fetches a catalog nor keeps a
   *  half-finished Codex two-step around. */
  readonly open: boolean;
}

/**
 * One account-aware model list for both harnesses. Claude's values come from its
 * wrapper allowlist; Codex's come from that wrapper's app-server model list, and
 * Codex needs a second step because model and reasoning are applied together.
 */
export function RuntimeModelControls({
  api,
  canControl,
  catalogs,
  newRequestId = defaultRequestId,
  onClose,
  onModelChosen,
  onModelSent,
  onSwitchFailed,
  onSwitchSubmitted,
  onOpenTerminal,
  open,
  presentation = 'sheet',
  view,
}: RuntimeModelControlsProps) {
  const popover = presentation === 'popover';
  const { config, state } = view;
  const terminal = TERMINAL_STATUSES.has(state.status);
  const promptRefused = isPromptKnownBusy(state);
  // The picker is the harness's own: a harness Runtimes has no behaviour for has none, and is never given Claude's.
  const picker = harnessWords(config.harness)?.picker;
  const twoStep = picker === 'two-step';
  const { catalog, error: catalogError } = useRuntimeModelCatalog(
    catalogs,
    config.id,
    open && canControl && !terminal && picker !== undefined,
    config.harness,
  );
  const [selectedCodexModel, setSelectedCodexModel] = useState<RuntimeModelChoice | null>(null);
  const [submittingTarget, setSubmittingTarget] = useState<{ model: string; effort?: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const submitting = submittingTarget !== null;

  // The session identity is the trigger: a session switch must discard a notice or a
  // half-finished Codex step that belonged to the previous session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope reset trigger, see above
  useEffect(() => {
    setFailure(null);
    setNotice(null);
    setSelectedCodexModel(null);
    setSubmittingTarget(null);
  }, [config.id]);

  useEffect(() => {
    if (open) return;
    setSelectedCodexModel(null);
  }, [open]);

  const codexPickerFallback =
    twoStep && codexPickerFallbackNeeded(catalog, catalogError, selectedCodexModel ?? undefined);

  async function runModelCommand(model?: string, effort?: string) {
    if (!canControl || terminal || promptRefused || submitting) return;
    const targeted = Boolean(model);
    setSubmittingTarget({ model: model ?? 'native-picker', ...(effort ? { effort } : {}) });
    setFailure(null);
    setNotice(null);
    if (targeted) onSwitchSubmitted?.();
    if (model) onModelChosen?.(model, effort);
    try {
      await api.runtime(
        config.id,
        { action: 'model', ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
        newRequestId(),
      );
      if (twoStep && !model) {
        if (onOpenTerminal?.()) {
          onClose();
          return;
        }
        setNotice('Codex opened its native picker in Terminal. No switch is claimed until Codex reports one.');
      } else if (twoStep) {
        if (model) onModelSent?.(model, effort);
        setSelectedCodexModel(null);
        setNotice(
          effort
            ? `Codex confirmed ${model} · ${effort} from its runtime settings.`
            : `Codex confirmed ${model} from its runtime settings.`,
        );
      } else {
        if (model) onModelSent?.(model, effort);
        setNotice('Model command sent. The bar names it as sent; Claude does not echo the model back.');
      }
    } catch (cause) {
      if (targeted) onSwitchFailed?.();
      setFailure(failureMessage(cause));
    } finally {
      setSubmittingTarget(null);
    }
  }

  const title = 'Switch model in place';
  if (picker === undefined) return <UnusableHarness harness={config.harness} title={title} />;
  if (terminal) {
    return (
      <div className="border-border-soft border-t pt-3">
        <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
        <p className="mt-1 text-meta text-muted leading-base">
          In-session model switching requires a running session. Resume or relaunch this session before changing its
          runtime model.
        </p>
      </div>
    );
  }
  if (!canControl) {
    return (
      <div className="border-border-soft border-t pt-3">
        <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
        <p className="mt-1 text-meta text-muted leading-base">
          This daemon is read-only, so it cannot send a native model command to the running session.
        </p>
      </div>
    );
  }

  return (
    <div className={popover ? undefined : 'border-border-soft border-t pt-3'}>
      {popover ? null : (
        <>
          <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
          <p className="mt-1 text-meta text-muted leading-base">
            Changes the model inside this running session. It does not move accounts, relaunch the pane, or discard its
            context.
          </p>
        </>
      )}
      {promptRefused ? (
        <p className="mt-2 text-meta text-warn leading-base">
          Wait for an idle prompt before switching model. The daemon refuses a busy pane instead of queueing this
          command.
        </p>
      ) : null}

      {selectedCodexModel ? (
        <RuntimeReasoningStep
          backDisabled={submitting}
          currentEffort={state.observedModel === selectedCodexModel.value ? state.observedReasoningEffort : undefined}
          disabled={submitting || promptRefused}
          model={selectedCodexModel}
          onBack={() => setSelectedCodexModel(null)}
          onChoose={effort => void runModelCommand(selectedCodexModel.value, effort)}
          presentation={presentation}
          submittingEffort={submittingTarget?.effort}
        />
      ) : (
        <RuntimeModelChoices
          choices={catalog?.choices ?? null}
          // Before the harness has reported a model, the one it was LAUNCHED on is the
          // one in force — the same fallback the chip reads, so the two agree.
          currentModel={runtimeModelInForce(view)}
          disabled={submitting || promptRefused}
          error={catalogError}
          harness={config.harness}
          onChoose={choice => {
            if (twoStep && choice.reasoningEfforts.length > 0) setSelectedCodexModel(choice);
            else void runModelCommand(choice.value);
          }}
          onCustom={
            picker === 'allowlist' && catalog?.catalog?.customIds === true
              ? model => void runModelCommand(model)
              : undefined
          }
          presentation={presentation}
          submittingModel={submittingTarget?.model}
        />
      )}

      {codexPickerFallback ? (
        <NativePickerButton
          disabled={submitting || promptRefused}
          onAction={() => runModelCommand()}
          submitting={submitting}
        />
      ) : null}

      <RuntimeOutcome failure={failure} notice={notice} />
    </div>
  );
}

/** What a running ferret on a harness Runtimes has no behaviour for shows in place of a picker: the one sentence, no controls. */
function UnusableHarness({ harness, title }: { readonly harness: string; readonly title: string }) {
  return (
    <div className="border-border-soft border-t pt-3" data-harness-unusable={harness}>
      <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
      <p className="mt-1 text-meta text-muted leading-base" role="status">
        {unsupportedHarnessSentence(harness)}
      </p>
    </div>
  );
}

/** The shared Codex escape hatch, so both sheets offer it identically. */
function NativePickerButton({
  disabled,
  onAction,
  submitting,
}: {
  readonly disabled: boolean;
  readonly onAction: () => Promise<void>;
  readonly submitting: boolean;
}) {
  return (
    <ActionButton
      className="kt-btn !h-auto !justify-between !whitespace-normal !text-left mt-3 flex min-h-[44px] w-full min-w-[44px] items-center gap-sm py-2"
      disabled={disabled || submitting}
      onAction={onAction}
      busyLabel="Opening native picker…"
      icon={<Terminal aria-hidden="true" className="shrink-0" size={15} />}
      type="button"
    >
      Use native picker in Terminal
    </ActionButton>
  );
}

/** Notice and failure read the same in both sheets, so they are one component. */
function RuntimeOutcome({ failure, notice }: { readonly failure: string | null; readonly notice: string | null }) {
  return (
    <>
      {notice ? (
        <p className="mt-2 text-ok text-ui leading-base" role="status">
          {notice}
        </p>
      ) : null}
      {failure ? (
        <p
          className="mt-2 rounded-panel border border-err-border bg-surface-2 p-panel text-err text-ui leading-base"
          role="alert"
        >
          {failure}
        </p>
      ) : null}
    </>
  );
}

/**
 * WHERE A PICKER IS DRAWN. The composer opens these bodies in one of two shells:
 * a bottom sheet on a phone, where the thumb is and a full-width list is the
 * comfortable target, and a small popover anchored to the chip everywhere else,
 * where a sheet rising from the bottom of a wide window was all chrome and no
 * choice. The `popover` bodies drop the headings and the explanatory prose — the
 * popover's own title says what it is — and keep every warning, refusal, notice
 * and failure, because those are the facts a switch is honest about.
 */
export type { RuntimePickerPresentation };

/** One choice in a runtime picker: what it reads as, and what choosing it does. */
export interface RuntimeChoiceItem {
  readonly key: string;
  readonly label: string;
  /** The full spoken name; the consumers keep their established phrasing. */
  readonly ariaLabel: string;
  /** The value in force: drawn with a check and announced as checked. */
  readonly checked: boolean;
  readonly pending?: boolean;
  /** A short tag beside the name, such as `Default`. */
  readonly badge?: string;
  /** The raw value, when it differs from the name a reader is shown: the row's tooltip, never drawn. */
  readonly detail?: string;
  /** The catalog's own one-line description, when it has one. */
  readonly description?: string;
  /** The heading of the group it is listed under (a model catalog's tier); items of one group are adjacent. */
  readonly group?: string;
  /** Not choosable now, whatever the rest of the list is doing; its `description` says why. */
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

/** Adjacent items under one heading, in order; one headless run when no item has a group. */
const menuGroups = (items: readonly RuntimeChoiceItem[]): readonly { group?: string; items: RuntimeChoiceItem[] }[] => {
  const groups: { group?: string; items: RuntimeChoiceItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.group === item.group) last.items.push(item);
    else groups.push({ ...(item.group === undefined ? {} : { group: item.group }), items: [item] });
  }
  return groups;
};

export interface RuntimeChoiceMenuProps {
  readonly ariaLabel: string;
  readonly items: readonly RuntimeChoiceItem[];
  readonly disabled: boolean;
  /** Rows sized for a pointer (popover) or for a thumb (sheet). */
  readonly presentation?: RuntimePickerPresentation;
}

const MENU_ITEM = '[role="menuitemradio"]:not(:disabled)';

/**
 * Whether a list may take focus when it appears. A host that draws several lists at once (the composer's popover holds
 * model, reasoning and speed) says which one the reader asked for, so a list that finishes loading later does not pull
 * focus away from it. Everywhere else a list takes focus on the value in force, as it always has.
 */
export const RuntimeMenuFocusContext = createContext(true);

/**
 * The single-choice list both pickers draw, in both shells.
 *
 * A `menu` of `menuitemradio`s rather than a radiogroup, because choosing here is
 * an ACTION — it sends a command to a running harness — and a radiogroup's arrow
 * keys select as they move. Arrow keys and Home/End only move focus; Enter or
 * Space chooses. The tab stop roves with focus and starts on the value in force,
 * which is also where focus lands when the list appears, so a keyboard reader who
 * opened the picker is standing on the current choice.
 *
 * A `div`, not the `<ul>` it replaced: a list element cannot take an interactive
 * role, and the menu role is what carries the label and the single-choice group.
 */
export function RuntimeChoiceMenu({ ariaLabel, items, disabled, presentation = 'sheet' }: RuntimeChoiceMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const initial = items.find(item => item.checked)?.key ?? items[0]?.key;
  const mayFocus = useContext(RuntimeMenuFocusContext);
  const [activeKey, setActiveKey] = useState(initial);
  const stop = items.some(item => item.key === activeKey) ? activeKey : initial;

  // Land on the value in force when the list first appears.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on first appearance only
  useEffect(() => {
    if (mayFocus) listRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const nodes = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(MENU_ITEM)];
    const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const last = nodes.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = at < 0 || at === last ? 0 : at + 1;
        break;
      case 'ArrowUp':
        next = at <= 0 ? last : at - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      case 'Enter':
      case ' ':
        // Handled here rather than left to the button so one key press is one
        // choice in every engine; a choice that was focused but became disabled
        // (a submit in flight) is simply not in `nodes`.
        event.preventDefault();
        nodes[at]?.click();
        return;
      default:
        return;
    }
    event.preventDefault();
    nodes[next]?.focus();
  };

  const dense = presentation === 'popover';
  return (
    <div
      aria-label={ariaLabel}
      aria-orientation="vertical"
      className={cn('grid gap-px', dense ? 'm-0' : 'mt-2')}
      onKeyDown={onKeyDown}
      ref={listRef}
      role="menu"
    >
      {menuGroups(items).map(({ group, items: grouped }) => {
        const buttons = grouped.map(item => (
          <button
            aria-busy={item.pending || undefined}
            aria-checked={item.checked}
            aria-label={item.ariaLabel}
            className={cn('kt-menu-item', dense ? '[--menu-item-py:4px]' : '[--menu-item-py:6px] [--menu-item-h:44px]')}
            disabled={disabled || item.disabled === true}
            key={item.key}
            onClick={item.onSelect}
            onFocus={() => setActiveKey(item.key)}
            role="menuitemradio"
            tabIndex={item.key === stop ? 0 : -1}
            title={[item.description, item.detail].filter(Boolean).join(' · ') || undefined}
            type="button"
          >
            <span aria-hidden="true" className="flex w-4 shrink-0 justify-center text-accent">
              {item.checked ? <Check size={14} /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-sm">
                <span className="truncate font-semibold text-ui">{item.label}</span>
                {item.badge ? <span className="kt-label shrink-0">{item.badge}</span> : null}
              </span>
              {item.description ? (
                <span className="block truncate text-meta text-muted leading-base">{item.description}</span>
              ) : null}
            </span>
            {item.pending ? <Spinner className="shrink-0" size={15} wait /> : null}
          </button>
        ));
        if (group === undefined) return buttons;
        return (
          <fieldset aria-label={group} className="m-0 grid min-w-0 gap-px border-0 p-0" key={group}>
            <div aria-hidden="true" className="kt-label px-cell-x pt-1.5 pb-0.5">
              {group}
            </div>
            {buttons}
          </fieldset>
        );
      })}
    </div>
  );
}

export interface RuntimeModelChoicesProps {
  readonly harness: RuntimeSessionView['config']['harness'];
  readonly choices: readonly RuntimeModelChoice[] | null;
  readonly error: unknown;
  readonly currentModel?: string;
  readonly submittingModel?: string;
  readonly disabled: boolean;
  readonly onChoose: (model: RuntimeModelChoice) => void;
  /** Offered when the login's provider takes ids beyond its catalog: sends the typed id. */
  readonly onCustom?: ((model: string) => void) | undefined;
  readonly presentation?: RuntimePickerPresentation;
}

/** Presentational: the parent owns submit, notices and the Codex second step. */
export function RuntimeModelChoices({
  choices,
  currentModel,
  disabled,
  error,
  harness,
  onChoose,
  onCustom,
  presentation = 'sheet',
  submittingModel,
}: RuntimeModelChoicesProps) {
  const picker = harnessWords(harness)?.picker;
  if (error) {
    // In the composer's popover this is a quiet line, said once: a daemon whose runtime discovery is not built yet is
    // a fact about the machine, not an alarm, and the person only sees it by opening the picker.
    if (presentation === 'popover')
      return (
        <p
          className="m-0 px-cell-x py-1 text-meta text-muted leading-base"
          data-model-choices-unavailable=""
          role="status"
        >
          Model choices are unavailable: {runtimeModelCatalogErrorMessage(error)}
        </p>
      );
    return (
      <p
        className="mt-2 rounded-panel border border-err-border bg-surface-2 p-panel text-err text-ui leading-base"
        role="alert"
      >
        Account-aware model choices are unavailable: {runtimeModelCatalogErrorMessage(error)}
      </p>
    );
  }
  if (choices === null) {
    return <Loading kind="bar" label="Loading account-aware model choices…" />;
  }
  if (choices.length === 0) {
    return (
      <p className="mt-2 text-meta text-muted leading-base">
        This account does not advertise any in-place model choices.
      </p>
    );
  }
  return (
    <div className={presentation === 'popover' ? undefined : 'mt-3'}>
      {presentation === 'popover' ? null : (
        <p aria-live="polite" className="m-0 text-meta text-muted leading-base" role="status">
          {picker === 'two-step'
            ? 'Live choices from this account’s Codex model catalog. Choose a model, then one of its advertised reasoning levels.'
            : picker === 'allowlist'
              ? 'Only this account’s advertised Claude choices are shown. The model chip updates when Claude confirms a switch.'
              : unsupportedHarnessSentence(harness)}
        </p>
      )}
      <RuntimeChoiceMenu
        ariaLabel={`Switch ${harness} model in place`}
        disabled={disabled}
        items={groupByTier(choices).flatMap(group =>
          group.items.map(choice => {
            const current = choice.value === currentModel;
            const description = choice.description ?? contextWords(choice.context);
            return {
              key: choice.value,
              label: choice.label,
              ariaLabel: `Switch model in place to ${choice.label}${current ? ', current' : ''}`,
              checked: current,
              pending: choice.value === submittingModel,
              ...(group.heading === undefined ? {} : { group: group.heading }),
              ...(!current && choice.isDefault ? { badge: 'Default' } : {}),
              // The raw id is on demand (the row's tooltip), never drawn beside the name a reader chose by.
              ...(choice.label === choice.value ? {} : { detail: choice.value }),
              ...(description ? { description } : {}),
              onSelect: () => onChoose(choice),
            };
          }),
        )}
        presentation={presentation}
      />
      {onCustom ? <CustomModelForm disabled={disabled} onSubmit={onCustom} presentation={presentation} /> : null}
    </div>
  );
}

/**
 * "Custom id…": for a login whose provider serves ids beyond its catalog (docs/model-catalog.md). The
 * id is checked as one word a CLI takes after `/model` before it is sent; the daemon checks it again.
 */
function CustomModelForm({
  disabled,
  onSubmit,
  presentation = 'sheet',
}: {
  readonly disabled: boolean;
  readonly onSubmit: (model: string) => void;
  readonly presentation?: RuntimePickerPresentation;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const id = value.trim();
  const valid = CUSTOM_MODEL_ID.test(id);
  const dense = presentation === 'popover';
  if (!open)
    return (
      <button
        className={cn(
          'mt-1 flex w-full items-center rounded-control px-cell-x text-left text-fg-soft text-ui hover:bg-surface-2',
          dense ? 'min-h-[34px]' : 'min-h-[44px]',
        )}
        disabled={disabled}
        onClick={() => setOpen(true)}
        type="button"
      >
        <span className="w-4 shrink-0" />
        <span className="pl-sm">Custom id…</span>
      </button>
    );
  return (
    <form
      className="mt-1 flex flex-wrap items-center gap-sm border-border-soft border-t px-cell-x pt-2"
      onSubmit={event => {
        event.preventDefault();
        if (valid) onSubmit(id);
      }}
    >
      <input
        aria-describedby={id.length > 0 && !valid ? 'custom-model-id-problem' : undefined}
        aria-label="Custom model id"
        className="kt-input mono min-h-[36px] min-w-0 flex-1"
        onChange={event => setValue(event.target.value)}
        placeholder="provider/model-id"
        spellCheck={false}
        value={value}
      />
      <button className="kt-btn min-h-[36px]" disabled={disabled || !valid} type="submit">
        Switch
      </button>
      {id.length > 0 && !valid ? (
        <p className="m-0 w-full text-err text-meta" id="custom-model-id-problem">
          One word: letters, digits and . _ : ~ / @ + - (a context suffix such as [1m] is fine).
        </p>
      ) : null}
    </form>
  );
}

/** `xhigh` is the one level whose spoken name is not just its value capitalised. */
export const effortDisplayName = (effort: string): string =>
  effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);

interface RuntimeReasoningStepProps {
  readonly model: RuntimeModelChoice;
  readonly currentEffort?: string;
  readonly submittingEffort?: string;
  readonly disabled: boolean;
  readonly backDisabled: boolean;
  readonly onBack: () => void;
  readonly onChoose: (effort: string) => void;
  readonly presentation?: RuntimePickerPresentation;
}

/**
 * Codex's second step. kteam put `autoFocus` on Back so the reader is never
 * stranded in a sub-step they cannot leave by keyboard; the same move is made
 * here with a ref, which is this repo's idiom and keeps the a11y rule honest.
 */
function RuntimeReasoningStep({
  backDisabled,
  currentEffort,
  disabled,
  model,
  onBack,
  onChoose,
  presentation,
  submittingEffort,
}: RuntimeReasoningStepProps) {
  const backRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    backRef.current?.focus();
  }, []);
  return (
    <div className={presentation === 'popover' ? undefined : 'mt-3'}>
      <button
        className="kt-btn flex min-h-[44px] min-w-[44px] items-center px-3"
        disabled={backDisabled}
        onClick={onBack}
        ref={backRef}
        type="button"
      >
        Back to models
      </button>
      <RuntimeReasoningChoices
        currentEffort={currentEffort}
        disabled={disabled}
        model={model}
        onChoose={onChoose}
        presentation={presentation}
        submittingEffort={submittingEffort}
      />
    </div>
  );
}

export interface RuntimeReasoningChoicesProps {
  readonly model: RuntimeModelChoice;
  readonly currentEffort?: string;
  readonly submittingEffort?: string;
  readonly disabled: boolean;
  readonly onChoose: (effort: string) => void;
  readonly presentation?: RuntimePickerPresentation | undefined;
}

export function RuntimeReasoningChoices({
  currentEffort,
  disabled,
  model,
  onChoose,
  presentation = 'sheet',
  submittingEffort,
}: RuntimeReasoningChoicesProps) {
  if (model.reasoningEfforts.length === 0)
    return (
      <p className="mt-2 rounded-panel border border-err-border bg-surface-2 p-panel text-err text-ui" role="alert">
        {model.label} did not advertise any supported reasoning levels. Use Codex’s native Terminal picker instead.
      </p>
    );
  return (
    <div className={presentation === 'popover' ? undefined : 'mt-3'}>
      {presentation === 'popover' ? null : (
        <p aria-live="polite" className="m-0 text-meta text-muted leading-base" role="status">
          Reasoning for <span className="mono text-fg-soft">{model.value}</span>. The switch stays pending until Codex
          reports this exact model and level.
        </p>
      )}
      <RuntimeChoiceMenu
        ariaLabel={`Set reasoning for ${model.label}`}
        disabled={disabled}
        items={model.reasoningEfforts.map(effort => {
          const current = effort.value === currentEffort;
          return {
            key: effort.value,
            label: effortDisplayName(effort.value),
            ariaLabel: `Set ${model.label} reasoning to ${effortDisplayName(effort.value)}${current ? ', current' : ''}`,
            checked: current,
            pending: effort.value === submittingEffort,
            ...(!current && effort.value === model.defaultReasoningEffort ? { badge: 'Default' } : {}),
            ...(effort.description ? { description: effort.description } : {}),
            onSelect: () => onChoose(effort.value),
          };
        })}
        presentation={presentation}
      />
    </div>
  );
}

/** The four Claude levels, mirroring `RuntimeModelChoices`. Presentational: the
 *  parent owns submit + notices. `current` is the level last SENT this session,
 *  else the one the session launched with — Claude never echoes it back. */
export function ClaudeEffortChoices({
  current,
  disabled,
  levels = CLAUDE_EFFORT_LEVELS,
  model,
  onChoose,
  presentation = 'sheet',
}: {
  readonly current?: string | undefined;
  readonly disabled: boolean;
  /** The levels the model in force takes, from its login's model catalog; Claude Code's own when it has none. */
  readonly levels?: readonly string[];
  /** The model in force, named when it takes no effort at all. */
  readonly model?: string | undefined;
  readonly onChoose: (level: string) => void;
  readonly presentation?: RuntimePickerPresentation | undefined;
}) {
  if (levels.length === 0)
    return (
      <p
        className={cn('text-meta text-muted leading-base', presentation === 'popover' ? 'm-0 px-cell-x py-1' : 'mt-3')}
      >
        {model ?? 'This model'} takes no reasoning effort, so there is nothing to set.
      </p>
    );
  return (
    <div className={presentation === 'popover' ? undefined : 'mt-3'}>
      {presentation === 'popover' ? null : (
        <p className="m-0 text-meta text-muted leading-base">
          Reasoning effort for new Claude turns. Persists to this account’s settings (saved as the default for new
          sessions). Claude does not echo the level back, so it is shown as sent, not re-verified.
        </p>
      )}
      <RuntimeChoiceMenu
        ariaLabel="Set Claude reasoning effort"
        disabled={disabled}
        items={levels.map(level => ({
          key: level,
          label: effortDisplayName(level),
          ariaLabel: `Set reasoning effort to ${level}`,
          checked: level === current,
          onSelect: () => onChoose(level),
        }))}
        presentation={presentation}
      />
      {presentation === 'popover' ? (
        <p className="mt-1 mb-0 border-border-soft border-t px-cell-x pt-1.5 pb-0.5 text-meta text-muted leading-base">
          The thinking level is also saved as this account’s default for new sessions.
        </p>
      ) : null}
    </div>
  );
}

export type RuntimeEffortControlsProps = RuntimeControlBase;

/**
 * The reasoning-effort sibling of `RuntimeModelControls`. It is deliberately a
 * SEPARATE surface, not a section grafted into the model control — see the file
 * header for why the two harnesses cannot share one flow.
 */
export function RuntimeEffortControls({
  api,
  canControl,
  catalogs,
  claudeEffort,
  newRequestId = defaultRequestId,
  onClaudeEffortSent,
  onClose,
  onModelChosen,
  onModelSent,
  onSwitchFailed,
  onSwitchSubmitted,
  onOpenTerminal,
  presentation = 'sheet',
  view,
}: RuntimeEffortControlsProps) {
  const popover = presentation === 'popover';
  const { config, state } = view;
  const terminal = TERMINAL_STATUSES.has(state.status);
  const promptRefused = isPromptKnownBusy(state);
  const [submitting, setSubmitting] = useState(false);
  const [codexSubmittingEffort, setCodexSubmittingEffort] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const picker = harnessWords(config.harness)?.picker;
  const { catalog, error: catalogError } = useRuntimeModelCatalog(
    catalogs,
    config.id,
    canControl && !terminal && picker !== undefined,
    config.harness,
  );

  // Same session-identity reset as the model sheet: a session switch clears any
  // result that belonged to the previous session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope reset trigger, see above
  useEffect(() => {
    setFailure(null);
    setNotice(null);
    setCodexSubmittingEffort(null);
  }, [config.id]);

  const runningModel = runtimeModelInForce(view);
  const currentCodexModel = catalog?.choices.find(choice => choice.value === runningModel);
  const claudeLevels = claudeEffortLevels(catalog, runningModel);
  const codexPickerFallback =
    picker === 'two-step' && codexPickerFallbackNeeded(catalog, catalogError, currentCodexModel, true);

  async function runEffortCommand(level: string) {
    if (!canControl || terminal || promptRefused || submitting) return;
    setSubmitting(true);
    setCodexSubmittingEffort(null);
    setFailure(null);
    setNotice(null);
    try {
      await api.runtime(config.id, { action: 'effort', effort: level }, newRequestId());
      onClaudeEffortSent?.(level);
      setNotice(
        level === 'max'
          ? 'Effort set to max for this session. Claude Code does not save max as a default; the next turn uses it.'
          : `Effort set to ${level}. Saved as this account’s default for new sessions, and the next turn uses it.`,
      );
    } catch (cause) {
      setFailure(failureMessage(cause));
    } finally {
      setCodexSubmittingEffort(null);
      setSubmitting(false);
    }
  }

  async function runCodexEffort(model: RuntimeModelChoice, effort: string) {
    if (!canControl || terminal || promptRefused || submitting) return;
    setSubmitting(true);
    setCodexSubmittingEffort(effort);
    setFailure(null);
    setNotice(null);
    onSwitchSubmitted?.();
    onModelChosen?.(model.value, effort);
    try {
      await api.runtime(config.id, { action: 'model', model: model.value, effort }, newRequestId());
      onModelSent?.(model.value, effort);
      setNotice(`Codex confirmed ${model.value} · ${effort} from its runtime settings.`);
    } catch (cause) {
      onSwitchFailed?.();
      setFailure(failureMessage(cause));
    } finally {
      setCodexSubmittingEffort(null);
      setSubmitting(false);
    }
  }

  async function openCodexPickerFallback() {
    if (!canControl || terminal || promptRefused || submitting) return;
    setSubmitting(true);
    setCodexSubmittingEffort(null);
    setFailure(null);
    setNotice(null);
    try {
      await api.runtime(config.id, { action: 'model' }, newRequestId());
      if (onOpenTerminal?.()) {
        onClose();
        return;
      }
      setNotice('Codex opened its native picker in Terminal. No switch is claimed until Codex reports one.');
    } catch (cause) {
      setFailure(failureMessage(cause));
    } finally {
      setSubmitting(false);
    }
  }

  const title = 'Reasoning effort';
  if (terminal) {
    return (
      <div className="mt-4 border-border-soft border-t pt-3">
        <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
        <p className="mt-1 text-meta text-muted leading-base">
          Changing the reasoning level requires a running session. Resume or relaunch this session first.
        </p>
      </div>
    );
  }
  if (!canControl) {
    return (
      <div className="mt-4 border-border-soft border-t pt-3">
        <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>
        <p className="mt-1 text-meta text-muted leading-base">
          This daemon is read-only, so it cannot change the running session’s reasoning level.
        </p>
      </div>
    );
  }

  return (
    <div className={popover ? undefined : 'mt-4 border-border-soft border-t pt-3'}>
      {popover ? null : <h3 className="m-0 font-semibold text-fg text-ui">{title}</h3>}
      {promptRefused ? (
        <p className="mt-2 text-meta text-warn leading-base">
          Wait for an idle prompt before changing the reasoning level. The daemon refuses a busy pane instead of
          queueing this command.
        </p>
      ) : null}

      {picker === undefined ? (
        <p className="m-0 text-meta text-muted leading-base" data-harness-unusable={config.harness} role="status">
          {unsupportedHarnessSentence(config.harness)}
        </p>
      ) : picker === 'allowlist' ? (
        <ClaudeEffortChoices
          current={claudeEffort}
          disabled={submitting || promptRefused}
          levels={claudeLevels}
          model={currentCodexModel?.label ?? runningModel}
          onChoose={level => void runEffortCommand(level)}
          presentation={presentation}
        />
      ) : (
        <div className={popover ? undefined : 'mt-3'}>
          {catalogError && popover ? (
            // The cause is said once, by the model list beside it.
            <p className="m-0 px-cell-x py-1 text-meta text-muted leading-base" role="status">
              Reasoning choices are unavailable until the model list can be read.
            </p>
          ) : catalogError ? (
            <p
              className="m-0 rounded-panel border border-err-border bg-surface-2 p-panel text-err text-ui leading-base"
              role="alert"
            >
              Account-aware reasoning choices are unavailable: {runtimeModelCatalogErrorMessage(catalogError)}
            </p>
          ) : catalog === null ? (
            <Loading kind="bar" label="Loading account-aware reasoning choices…" />
          ) : currentCodexModel ? (
            <RuntimeReasoningChoices
              currentEffort={state.observedReasoningEffort?.trim() || config.launchReasoningEffort}
              disabled={submitting || promptRefused}
              model={currentCodexModel}
              onChoose={effort => void runCodexEffort(currentCodexModel, effort)}
              presentation={presentation}
              submittingEffort={codexSubmittingEffort ?? undefined}
            />
          ) : (
            <p
              className="m-0 rounded-panel border border-err-border bg-surface-2 p-panel text-err text-ui"
              role="alert"
            >
              The running model ({runningModel ?? 'unknown'}) is not in this account’s current Codex catalog. Refresh
              the session or use the native Terminal picker.
            </p>
          )}
          {codexPickerFallback ? (
            <NativePickerButton
              disabled={submitting || promptRefused}
              onAction={openCodexPickerFallback}
              submitting={submitting}
            />
          ) : null}
        </div>
      )}

      <RuntimeOutcome failure={failure} notice={notice} />
    </div>
  );
}

export interface RuntimeSpeedControlsProps extends RuntimeControlBase {
  /** Whether the ferret runs in fast mode now: what the harness last reported, else what it launched with. */
  readonly fast: boolean;
  /** A switch was accepted: the host shows the new speed on its chip. */
  readonly onFastSent?: (fast: boolean) => void;
}

/**
 * The speed sibling of the model and effort controls: Normal or Fast, on the `fast` action the daemon already takes.
 * Fast is offered only where the catalog CONFIRMS the model in force has it. Where the catalog says it has not (or the
 * ferret is finished, or the origin is read-only) the control says so in a plain sentence instead of drawing a choice
 * that could only be refused; while the catalog is still loading, cannot be read, or does not list the model, Fast is
 * drawn disabled with the reason beside it, never offered on a guess. Normal stays choosable throughout.
 */
export function RuntimeSpeedControls({
  api,
  canControl,
  catalogs,
  fast,
  newRequestId = defaultRequestId,
  onClose,
  onFastSent,
  presentation = 'sheet',
  view,
}: RuntimeSpeedControlsProps) {
  const popover = presentation === 'popover';
  const { config, state } = view;
  const terminal = TERMINAL_STATUSES.has(state.status);
  const promptRefused = isPromptKnownBusy(state);
  const [submitting, setSubmitting] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The speed is the harness's own to change: a harness Runtimes has no behaviour for gets the sentence, and no request.
  const usable = harnessWords(config.harness) !== undefined;
  const { catalog, error: catalogError } = useRuntimeModelCatalog(
    catalogs,
    config.id,
    canControl && !terminal && usable,
    config.harness,
  );

  // A session switch clears the result that belonged to the previous session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope reset trigger, see above
  useEffect(() => {
    setFailure(null);
  }, [config.id]);

  const running = runtimeModelInForce(view);
  const supported = catalog?.choices.find(choice => choice.value === running)?.fast;
  // Why Fast cannot be offered yet, said plainly; absent only when the catalog confirmed the model has it.
  const unconfirmed =
    supported === true
      ? undefined
      : catalogError
        ? 'Not offered: the model list is unavailable'
        : catalog === null
          ? 'Checking whether this model has Fast…'
          : running === undefined
            ? 'Not offered: the model is not known yet'
            : 'Not offered: this model is not in the list';

  async function choose(next: boolean) {
    if (!canControl || terminal || promptRefused || submitting !== null || (next && supported !== true)) return;
    setSubmitting(next);
    setFailure(null);
    try {
      await api.runtime(config.id, { action: 'fast', fast: next }, newRequestId());
      onFastSent?.(next);
      onClose();
    } catch (cause) {
      setFailure(failureMessage(cause));
    } finally {
      setSubmitting(null);
    }
  }

  const lead = popover
    ? 'm-0 px-cell-x py-1 text-meta text-muted leading-base'
    : 'mt-3 text-meta text-muted leading-base';
  if (!usable)
    return (
      <p className={lead} data-harness-unusable={config.harness} role="status">
        {unsupportedHarnessSentence(config.harness)}
      </p>
    );
  if (terminal)
    return <p className={lead}>Changing the speed requires a running session. Resume this session first.</p>;
  if (!canControl)
    return <p className={lead}>This daemon is read-only, so it cannot change the running session’s speed.</p>;
  if (supported === false)
    return <p className={lead}>{running ?? 'This model'} has no fast mode, so it always runs at normal speed.</p>;

  return (
    <div className={popover ? undefined : 'mt-3'}>
      {promptRefused ? (
        <p className="mt-2 text-meta text-warn leading-base">
          Wait for an idle prompt before changing the speed. The daemon refuses a busy pane instead of queueing this
          command.
        </p>
      ) : null}
      <RuntimeChoiceMenu
        ariaLabel="Set speed"
        disabled={submitting !== null || promptRefused}
        items={[
          {
            key: 'normal',
            label: 'Normal',
            ariaLabel: `Set speed to normal${fast ? '' : ', current'}`,
            checked: !fast,
            pending: submitting === false,
            onSelect: () => void choose(false),
          },
          {
            key: 'fast',
            label: 'Fast',
            ariaLabel: `Set speed to fast${fast ? ', current' : ''}`,
            checked: fast,
            pending: submitting === true,
            description: unconfirmed ?? 'Quicker output, at a higher rate',
            disabled: unconfirmed !== undefined,
            onSelect: () => void choose(true),
          },
        ]}
        presentation={presentation}
      />
      <RuntimeOutcome failure={failure} notice={null} />
    </div>
  );
}
