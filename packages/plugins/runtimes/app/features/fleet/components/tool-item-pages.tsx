/**
 * New and Delete for the two kinds of component a TOOL's own plugin holds: settings and hooks
 * (`config/<tool>/settings/<name>.yaml`, `config/<tool>/hooks/<name>.yaml`).
 *
 * Runtimes may not write another plugin's file, so a change it stages for one is refused. These pages therefore write the
 * file itself, through the kernel's `/v1/config/file` — the door `fy harness claude-code hooks add` uses — so the plugin
 * that owns the kind checks the text, a raw key is refused, and an edit that loosens anything waits for the owner.
 */

import { type ReactNode, useId, useState } from 'react';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { ITEM_NAME_PATTERN, type ComponentKind, type ComponentView } from '../../../../contract/index.ts';
import { harnessName, supportedHarnessKeys } from '../../../../contract/harness-words.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { reasonOf, removeConfigFile } from '../../../lib/config-files.ts';
import { Button, SelectBox } from '../../../ui.ts';
import type { FileEditorProps } from '../profiles/profile-editor.tsx';
import { CatalogNote, Hint, LinkRow, PageHead, RowList } from './catalog-ui.tsx';
import { KIND_ONE, type ToolItemKind } from './component-model.ts';
import { itemHref } from './machine-links.ts';

/** Where a tool's own item is, under `config/`. */
export const toolItemPath = (harness: HarnessKey, kind: ToolItemKind, name: string): string =>
  `${harness}/${kind}/${name}.yaml`;

/** What a new file starts with: valid as it is, and it says what goes in. */
const STARTER: Readonly<Record<ToolItemKind, string>> = {
  hooks: '# Your tool’s own "hooks" part goes here:\nhooks: {}\n',
  settings: '# For example:\n# settings:\n#   model: opus\nsettings: {}\n',
};

const WHAT_IT_IS: Readonly<Record<ToolItemKind, string>> = {
  hooks: 'Hooks run commands on this machine. Add only ones you trust.',
  settings: 'The tool’s own settings, as its settings file names them.',
};

/** The two things that can come of a save, as the page the editor was opened from needs them. */
export type SavedAs = Parameters<FileEditorProps['onChanged']>[0];

/** Why this name cannot be used, or `undefined`. A tool's items are named like its files. */
function toolItemNameProblem(name: string, kind: ComponentKind, existing: readonly ComponentView[]) {
  if (name === '') return undefined;
  if (!ITEM_NAME_PATTERN.test(name)) return 'Use letters and numbers, with single dashes between words.';
  if (existing.some(component => component.kind === kind && component.name === name))
    return `You already have one called ${name}.`;
  return undefined;
}

export function NewToolItemPage({
  kind,
  existing,
  online,
  renderFileEditor,
  onBack,
  onSaved,
}: {
  readonly kind: ToolItemKind;
  readonly existing: readonly ComponentView[];
  readonly online: boolean;
  readonly renderFileEditor: (editor: FileEditorProps) => ReactNode;
  readonly onBack: () => void;
  readonly onSaved: (name: string, as: SavedAs) => void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [harness, setHarness] = useState<HarnessKey>(supportedHarnessKeys()[0] as HarnessKey);
  const [writing, setWriting] = useState(false);
  const [saved, setSaved] = useState<SavedAs | undefined>(undefined);
  const chosen = name.trim();
  const problem = toolItemNameProblem(chosen, kind, existing);
  return (
    <>
      <PageHead title={`New ${KIND_ONE[kind].toLowerCase()}`} onBack={onBack} />
      <Hint>{WHAT_IT_IS[kind]}</Hint>
      <div className="flex min-w-0 flex-col gap-3" data-component-form={kind}>
        <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-name`}>
          <span className="text-cell font-medium text-fg">Name</span>
          <input
            id={`${id}-name`}
            className="kt-input"
            value={name}
            autoComplete="off"
            aria-invalid={problem !== undefined}
            data-component-field="name"
            onChange={event => setName(event.currentTarget.value)}
          />
          {problem === undefined ? null : (
            <span className="text-cell text-err" data-component-problem="">
              {problem}
            </span>
          )}
        </label>
        <label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-harness`}>
          <span className="text-cell font-medium text-fg">Tool</span>
          <span className="contents" data-component-field="harness">
            <SelectBox
              id={`${id}-harness`}
              label="Tool"
              value={harness}
              onChange={next => setHarness(next as HarnessKey)}
              options={supportedHarnessKeys().map(key => ({ value: key, label: harnessName(key) }))}
            />
          </span>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="primary"
          data-component-write=""
          disabled={!online || chosen === '' || problem !== undefined}
          onClick={() => setWriting(true)}
        >
          Next: write it
        </Button>
        <Button type="button" variant="ghost" data-component-cancel="" onClick={onBack}>
          Cancel
        </Button>
      </div>
      {writing
        ? renderFileEditor({
            path: toolItemPath(harness, kind, chosen),
            title: `New ${KIND_ONE[kind].toLowerCase()}`,
            starter: STARTER[kind],
            onChanged: setSaved,
            // Only once the sheet is closed: what was saved is still being read there ("In effect", or what it waits for).
            onClose: () => (saved === undefined ? setWriting(false) : onSaved(chosen, saved)),
          })
        : null}
    </>
  );
}

/** Delete: not while a profile names it, then confirmed; the file is removed at the version that was just read. */
export function DeleteToolItem({
  component,
  kind,
  layerIn,
  machineName,
  online,
  client,
  onKeep,
  onDeleted,
}: {
  readonly component: ComponentView;
  readonly kind: ToolItemKind;
  readonly layerIn: readonly string[];
  readonly machineName: string;
  readonly online: boolean;
  readonly client: RuntimesClient;
  readonly onKeep: () => void;
  readonly onDeleted: (as: SavedAs) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const keep = (
    <Button type="button" size="sm" data-component-keep="" onClick={onKeep}>
      Keep it
    </Button>
  );
  if (layerIn.length > 0)
    return (
      <CatalogNote
        tone="danger"
        spot="delete"
        role="alert"
        title={`${component.name} is in use, so it can’t be deleted`}
        actions={keep}
      >
        <span>Open each profile and remove it there first:</span>
        <RowList label="Profiles">
          {layerIn.map(profile => (
            <LinkRow key={profile} title={profile} href={itemHref(machineName, 'profiles', profile)} />
          ))}
        </RowList>
      </CatalogNote>
    );
  const remove = () => {
    if (component.harness === undefined) return;
    setBusy(true);
    setRefused(undefined);
    removeConfigFile(client, toolItemPath(component.harness, kind, component.name)).then(
      result => onDeleted(result.outcome === 'pending' ? 'held' : 'applied'),
      (cause: unknown) => {
        setBusy(false);
        setRefused(`Nothing was deleted. ${reasonOf(cause)}`);
      },
    );
  };
  return (
    <CatalogNote
      tone="danger"
      spot="delete"
      role="alert"
      title={`Delete ${component.name}?`}
      actions={
        <>
          <Button
            type="button"
            size="sm"
            variant="danger"
            data-component-delete-confirm=""
            disabled={!online || busy}
            onClick={remove}
          >
            {busy ? 'Deleting…' : `Delete ${component.name}`}
          </Button>
          {keep}
        </>
      }
    >
      <span>Nothing uses it now. This can’t be undone.</span>
      {refused === undefined ? null : (
        <span className="text-err" data-component-delete-refused="">
          {refused}
        </span>
      )}
    </CatalogNote>
  );
}
