/**
 * New and Delete for the two kinds of component a TOOL's own plugin holds: settings and hooks
 * (`config/<tool>/settings/<name>.yaml`, `config/<tool>/hooks/<name>.yaml`).
 *
 * Runtimes may not write another plugin's file, so a change it stages for one is refused. These pages therefore write the
 * file itself, through the kernel's `/v1/config/file` — the door `fy harness claude-code hooks add` uses — so the plugin
 * that owns the kind checks the text, a raw key is refused, and an edit that loosens anything waits for the owner.
 */

import { type ReactNode, useEffect, useId, useState } from 'react';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { ITEM_NAME_PATTERN, type ComponentKind, type ComponentView } from '../../../../contract/index.ts';
import { harnessName, supportedHarnessKeys } from '../../../../contract/harness-words.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { configErrorCode, readConfigFile, reasonOf, removeConfigFile } from '../../../lib/config-files.ts';
import { Button, SelectBox } from '../../../ui.ts';
import type { FileEditorProps } from '../profiles/profile-editor.tsx';
import { CatalogNote, Hint, LinkRow, PageHead, RowList } from './catalog-ui.tsx';
import { readProfiles } from './account-catalog.ts';
import { KIND_ONE, listed, profilesWithLayer, type ToolItemKind } from './component-model.ts';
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

/** What the machine answers for a file no plugin that is on declares: a tool that is switched off has no items. */
const NO_SUCH_FILE = 'bad_request';

/**
 * Why a new item cannot have this name, read from the machine, or `undefined` when it is free. A name is taken for BOTH tools,
 * because a profile names an item without its tool; and it is taken by a file somebody made since the list was read, by one that
 * waits for the owner, and by one whose removal waits (it is off the disk and still in effect). A question the machine did not
 * answer THROWS: that is not a free name.
 */
async function nameTaken(client: RuntimesClient, kind: ToolItemKind, name: string): Promise<string | undefined> {
  const answers = await Promise.all(
    supportedHarnessKeys().map(async key => {
      try {
        const file = await readConfigFile(client, toolItemPath(key, kind, name));
        if (file.exists) return `You already have one called ${name}, for ${harnessName(key)}.`;
        if (file.state !== 'pending') return undefined;
        return `${name}, for ${harnessName(key)}, still waits to be deleted. Confirm that first, or choose another name.`;
      } catch (cause) {
        if (configErrorCode(cause) === NO_SUCH_FILE) return undefined;
        throw cause;
      }
    }),
  );
  return answers.find(answer => answer !== undefined);
}

export function NewToolItemPage({
  client,
  kind,
  existing,
  online,
  renderFileEditor,
  onBack,
  onSaved,
}: {
  readonly client: RuntimesClient;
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
  const [looking, setLooking] = useState(false);
  /** What the machine said about a name at the last press. The next press asks again: the reason may be gone. */
  const [refused, setRefused] = useState<{ readonly name: string; readonly why: string } | undefined>(undefined);
  const chosen = name.trim();
  const unusable = toolItemNameProblem(chosen, kind, existing);
  const problem = unusable ?? (refused?.name === chosen ? refused.why : undefined);
  const write = async (): Promise<void> => {
    setLooking(true);
    const why = await nameTaken(client, kind, chosen).catch(
      (cause: unknown) => `Could not check whether this name is free. ${reasonOf(cause)}`,
    );
    setLooking(false);
    setRefused(why === undefined ? undefined : { name: chosen, why });
    if (why === undefined) setWriting(true);
  };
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
            disabled={looking}
            autoComplete="off"
            aria-invalid={problem !== undefined}
            data-component-field="name"
            onChange={event => setName(event.currentTarget.value)}
          />
          {problem === undefined ? null : (
            <span className="text-cell text-err" role="alert" data-component-problem="">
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
          disabled={!online || looking || chosen === '' || unusable !== undefined}
          onClick={() => void write()}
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

/**
 * Delete: not while a profile names it (asked again at the press), then confirmed. The file is removed at the version it had when
 * this question opened: one that changed meanwhile is refused by the machine, and the next press is about the new version.
 */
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
  const [etag, setEtag] = useState<string | undefined>(undefined);
  const path = component.harness === undefined ? undefined : toolItemPath(component.harness, kind, component.name);
  const inUse = layerIn.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a refusal reads the file again, for the next press
  useEffect(() => {
    if (path === undefined || inUse) return undefined;
    let current = true;
    readConfigFile(client, path).then(
      file => current && setEtag(file.etag),
      (cause: unknown) => current && setRefused(`It could not be read. ${reasonOf(cause)}`),
    );
    return () => {
      current = false;
    };
  }, [client, path, inUse, refused]);
  const keep = (
    <Button type="button" size="sm" data-component-keep="" onClick={onKeep}>
      Keep it
    </Button>
  );
  if (inUse)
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
  const remove = async (): Promise<void> => {
    if (path === undefined || etag === undefined) return;
    setBusy(true);
    setRefused(undefined);
    try {
      const { profiles } = await readProfiles(client, { quiet: true });
      const users = profilesWithLayer(component.reference, profiles);
      if (users.length > 0) throw new Error(`${listed(users)} has it now. Remove it there first.`);
      const { outcome } = await removeConfigFile(client, path, etag);
      onDeleted(outcome === 'pending' ? 'held' : 'applied');
    } catch (cause) {
      setBusy(false);
      setRefused(`Nothing was deleted. ${reasonOf(cause)}`);
    }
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
            disabled={!online || busy || etag === undefined}
            onClick={() => void remove()}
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
