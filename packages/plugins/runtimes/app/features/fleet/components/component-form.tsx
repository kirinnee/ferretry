/**
 * The fields of a component, for Edit, for New and for "Create new …" inside Build a profile
 * (the prototype's `compForm`). One field set per kind, all of it plain text a person can type on a
 * phone: the instructions themselves, the command that starts an MCP server, skills and models one
 * per line, settings one `key = value` per line.
 */

import { Lock } from 'lucide-react';
import { useId } from 'react';
import { cn } from '../../../ui.ts';
import { SelectBox, Textarea } from '../../../ui.ts';
import {
  type ComponentDraft,
  draftDefault,
  componentDraftModels,
  type RegistryHarness,
  harnessBound,
  mcpDraftIsUrl,
  WITHHELD_ARGS_PROBLEM,
  WITHHELD_COMMAND_PROBLEM,
  WITHHELD_FLAGS_PROBLEM,
} from './component-model.ts';
import { harnessName, supportedHarnessKeys } from '../../../../contract/harness-words.ts';

const BODY_LABEL = {
  instructions: 'Instructions',
  mcp: 'Command',
  skills: 'Skills, one per line',
  settings: 'Settings, one key = value per line',
  hooks: 'Hooks',
  modelSets: 'Models, one per line',
} as const;

export interface ComponentFormProps {
  readonly draft: ComponentDraft;
  readonly onChange: (next: ComponentDraft) => void;
  /** Editing keeps the name and the harness: they are what the profiles that use it point at. */
  readonly editing: boolean;
  /** The form's problem, shown under the name when it is about the name. */
  readonly problem?: string;
}

export function ComponentForm({ draft, onChange, editing, problem }: ComponentFormProps) {
  const id = useId();
  const set = (patch: Partial<ComponentDraft>) => onChange({ ...draft, ...patch });
  const models = componentDraftModels(draft);
  const nameProblem = problem !== undefined && /name|called/u.test(problem) && draft.name !== '' ? problem : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-component-form={draft.kind}>
      <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-name`}>
        <span className="text-cell font-medium text-fg">Name</span>
        <input
          id={`${id}-name`}
          className={draft.kind === 'mcp' ? 'kt-input font-mono' : 'kt-input'}
          value={draft.name}
          disabled={editing}
          autoComplete="off"
          aria-invalid={nameProblem !== undefined}
          data-component-field="name"
          onChange={event => set({ name: event.currentTarget.value })}
        />
        {nameProblem === undefined ? null : <span className="text-cell text-err">{nameProblem}</span>}
      </label>

      {harnessBound(draft.kind) && !editing ? (
        <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-harness`}>
          <span className="text-cell font-medium text-fg">Tool</span>
          <span className="contents" data-component-field="harness">
            <SelectBox
              id={`${id}-harness`}
              label="Tool"
              value={draft.harness ?? 'claude-code'}
              onChange={next => set({ harness: next as RegistryHarness })}
              options={supportedHarnessKeys().map(harness => ({
                value: harness,
                label: harnessName(harness),
              }))}
            />
          </span>
        </label>
      ) : null}

      {draft.directory ? null : (
        <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-body`}>
          <span className="text-cell font-medium text-fg">{BODY_LABEL[draft.kind]}</span>
          <Textarea
            id={`${id}-body`}
            className={draft.kind === 'instructions' ? 'min-h-[160px]' : 'min-h-[96px] font-mono'}
            value={draft.body}
            disabled={draft.redacted}
            data-component-field="body"
            onChange={event => set({ body: event.currentTarget.value })}
          />
          {draft.kind === 'settings' ? (
            <span className="text-cell leading-base text-muted">
              Flags and environment go here too, e.g. <span className="font-mono">env.LOG_LEVEL = debug</span>. Secret
              values go in the secret store, not here.
            </span>
          ) : draft.kind === 'mcp' ? (
            <span className="text-cell leading-base text-muted">
              The command that starts the server, or its web address.
            </span>
          ) : null}
          {draft.wordsWithheld || draft.commandWithheld ? (
            <span className="text-cell leading-base text-warn" data-component-withheld="">
              {draft.commandWithheld
                ? WITHHELD_COMMAND_PROBLEM
                : draft.kind === 'mcp'
                  ? WITHHELD_ARGS_PROBLEM
                  : WITHHELD_FLAGS_PROBLEM}
            </span>
          ) : null}
        </label>
      )}

      {draft.kind === 'mcp' && mcpDraftIsUrl(draft) ? (
        <OAuthSwitch checked={draft.oauth} onChange={oauth => set({ oauth })} />
      ) : null}

      {draft.hiddenKeys.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-component-hidden="">
          {draft.hiddenKeys.map(key => (
            <li key={key} className="flex min-w-0 flex-wrap items-center gap-2 text-cell text-muted">
              <Lock size={12} aria-hidden="true" className="shrink-0" />
              <span className="font-mono text-fg">{key}</span>
              <span>hidden · kept as is</span>
            </li>
          ))}
        </ul>
      ) : null}

      {draft.kind === 'modelSets' && models.length > 0 ? (
        <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-default`}>
          <span className="text-cell font-medium text-fg">Default</span>
          <span className="contents" data-component-field="default">
            <SelectBox
              id={`${id}-default`}
              className="font-mono"
              label="Default"
              value={draftDefault(draft) ?? ''}
              onChange={next => set({ defaultModel: next })}
              options={models.map(model => ({ value: model, label: model }))}
            />
          </span>
        </label>
      ) : null}
    </div>
  );
}

/** "Signs in with OAuth": the server is signed in to from Ferretry, on its page (docs/mcp-oauth.md). */
function OAuthSwitch({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-component-field="oauth"
      onClick={() => onChange(!checked)}
      className={cn(
        'flex min-h-[44px] w-full items-center justify-between gap-3 rounded-control border px-control-x py-2 text-left transition-colors',
        checked ? 'border-accent bg-accent-soft' : 'border-border bg-surface-2 hover:border-accent',
      )}
    >
      <span className="min-w-0">
        <span className={cn('block text-ui font-semibold', checked ? 'text-accent' : 'text-fg')}>
          Signs in with OAuth
        </span>
        <span className="block text-meta leading-base text-muted">
          Sign in to it from its page here. Ferretry keeps the tokens in its secret store.
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full border transition-colors',
          checked ? 'border-accent bg-accent' : 'border-border-strong bg-surface',
        )}
      >
        <span
          className={cn(
            'absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full bg-fg transition-transform',
            checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
          )}
        />
      </span>
    </button>
  );
}
