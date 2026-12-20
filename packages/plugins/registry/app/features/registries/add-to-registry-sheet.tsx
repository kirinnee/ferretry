/**
 * "Add to registry…" on a skill or an MCP server, and "Publish update" on a registry item.
 *
 * The person picks a registry (or names a new one), presses Preview, reads everything that would be shared,
 * and only then presses Add. Add is bound to the digest of the preview they read: if the source changed
 * since, the daemon refuses and the next step is Preview again.
 */

import {
  type RegistryItemSource,
  type OwnedRegistry,
  type PublishedRegistryItem,
  revealHidden,
  type SharedItemPreview,
} from '../../../contract/wire/index.ts';
import { CircleAlert } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { Button, Loading, SelectBox } from '@ferretry/app/ui';
import { formatBytes, plural } from './registry-review-model.ts';
import { MarkedText, ReviewBody, WarningList } from './registry-review-view.tsx';
import { RegistrySheet, FailureLine, SharingOffPanel } from './registry-parts.tsx';
import { ChangesView } from './changes-view.tsx';
import {
  addRegistryItem,
  addExistingItem,
  type RegistryClient,
  type RegistryClientFactory,
  createRegistry,
  getSharedItem,
  listRegistry,
  makeDefault,
  makeVersionCurrent,
  previewRegistryItem,
  publishRegistryVersion,
} from './registries-api.ts';
import {
  addState,
  type RegistryChoice,
  choiceProblem,
  FROZEN_COPY_NOTE,
  type OwnerRefusal,
  ownerRefusal,
  previewButtonLabel,
  previewPlan,
} from './registries-model.ts';
import { currentDoneSentence, sameAsRetiredSentence } from './versions-model.ts';

/** Which registry item gets a new version, when this is "Publish update" rather than a first add. */
interface PublishTarget {
  readonly registryId: string;
  readonly itemId: string;
}

/** An item this machine already shares, going into one more registry at the version the person reviews. */
interface ExistingItem {
  readonly itemId: string;
  readonly version: number;
  /** Registries that already list it live; they are not offered. */
  readonly listedIn: readonly string[];
}

export interface AddToRegistrySheetProps {
  readonly connection: DaemonConnection;
  /** Where the source is: a SKILL.md path or skill name, or an MCP server id. */
  readonly source: RegistryItemSource;
  /** The skill or server name, as the row says it. */
  readonly label: string;
  readonly onClose: () => void;
  /** Called after an add or a publish landed, so a list can read again. */
  readonly onDone?: () => void;
  readonly publish?: PublishTarget;
  /** Open on this review already (a one-tap Add that stopped for it). Changing the registry keeps it. */
  readonly initial?: SharedItemPreview;
  /** One sentence above the review: why the tap stopped, or what refused it. */
  readonly notice?: string;
  /** The registry to preselect, when the machine has a default. */
  readonly preferRegistryId?: string;
  /** With no default yet: the name of the new registry the sheet offers, which becomes the default. */
  readonly suggestNewName?: string;
  /** Make a registry this sheet creates the default. */
  readonly asDefault?: boolean;
  /** "Add to another registry…": add-existing, not a first add from a source. */
  readonly existing?: ExistingItem;
  /** What this machine can do with versions; without it the sheet is the one it always was. */
  readonly versionTools?: VersionTools;
  /** Test and harness seam; the app uses the daemon-bound client. */
  readonly createClient?: RegistryClientFactory;
}

/** `changes`: show what would change before publishing (`registries.versions.1`). `makeCurrent`: offer an older version (`registries.versions.2`). */
interface VersionTools {
  readonly changes: boolean;
  readonly makeCurrent: boolean;
}

const NO_VERSION_TOOLS: VersionTools = { changes: false, makeCurrent: false };

const NOT_LISTED: readonly string[] = [];

type RegistryRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly registries: readonly OwnedRegistry[] }
  | { readonly kind: 'failed'; readonly refusal: OwnerRefusal };

type Landed = {
  readonly registryId: string;
  readonly registryName: string;
  readonly published: PublishedRegistryItem;
};

export function AddToRegistrySheet({
  connection,
  source,
  label,
  onClose,
  onDone,
  publish,
  initial,
  notice,
  preferRegistryId,
  suggestNewName,
  asDefault = false,
  existing,
  versionTools = NO_VERSION_TOOLS,
  createClient: injected,
}: AddToRegistrySheetProps) {
  const routed = useDaemonClient();
  const createClient: RegistryClientFactory = injected ?? routed;
  const [read, setRead] = useState<RegistryRead>({ kind: 'loading' });
  const [choice, setChoice] = useState<RegistryChoice | null>(null);
  const [newName, setNewName] = useState('');
  const [preview, setPreview] = useState<SharedItemPreview | null>(initial ?? null);
  const [note, setNote] = useState<string | null>(notice ?? null);
  /** Which press is working, so only that button shows the spinner; null when nothing is. */
  const [working, setWorking] = useState<'preview' | 'add' | 'current' | null>(null);
  const busy = working !== null;
  const [failure, setFailure] = useState<OwnerRefusal | null>(null);
  const [landed, setLanded] = useState<Landed | null>(null);
  const [madeCurrent, setMadeCurrent] = useState<number | null>(null);
  const [itemCurrent, setItemCurrent] = useState<number | null>(null);
  const autoPreviewed = useRef(false);
  const pickerId = useId();
  const nameId = useId();

  const listedIn = existing?.listedIn ?? NOT_LISTED;
  const readRegistry = useCallback(async (): Promise<readonly OwnedRegistry[] | null> => {
    try {
      const list = await listRegistry(await createClient(connection));
      setRead({ kind: 'ready', registries: list.registries });
      return list.registries;
    } catch (error) {
      setRead({ kind: 'failed', refusal: ownerRefusal(error) });
      return null;
    }
  }, [connection, createClient]);

  const start = useCallback(async (): Promise<void> => {
    const registries = await readRegistry();
    if (registries === null) return;
    const eligible = registries.filter(registry => !listedIn.includes(registry.id));
    const preferred = eligible.find(registry => registry.id === preferRegistryId);
    if (publish !== undefined) setChoice({ kind: 'existing', registryId: publish.registryId });
    else if (preferred !== undefined) setChoice({ kind: 'existing', registryId: preferred.id });
    else if (suggestNewName !== undefined) {
      setNewName(suggestNewName);
      setChoice({ kind: 'new', name: suggestNewName });
    } else if (eligible[0] !== undefined) setChoice({ kind: 'existing', registryId: eligible[0].id });
    else setChoice({ kind: 'new', name: '' });
  }, [readRegistry, publish, listedIn, preferRegistryId, suggestNewName]);

  useEffect(() => {
    void start();
  }, [start]);

  const registries = read.kind === 'ready' ? read.registries : [];
  const eligible = registries.filter(registry => !listedIn.includes(registry.id));
  const draft: RegistryChoice | null = choice?.kind === 'new' ? { kind: 'new', name: newName } : choice;
  const problem = publish === undefined ? choiceProblem(draft, registries) : null;

  const choose = (next: RegistryChoice): void => {
    setChoice(next);
    if (initial === undefined) setPreview(null);
    setFailure(null);
    setNote(null);
  };

  const runPreview = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (draft === null || (publish === undefined && problem !== null)) return;
    setWorking('preview');
    setFailure(null);
    setNote(null);
    try {
      const client: RegistryClient = await createClient(connection);
      let registryId = publish?.registryId;
      if (registryId === undefined) {
        const plan = previewPlan(draft, eligible);
        if (plan.kind === 'make-first') {
          registryId = (await createRegistry(client, plan.name)).id;
          await readRegistry();
          setChoice({ kind: 'existing', registryId });
        } else registryId = plan.registryId;
      }
      const itemId = publish?.itemId ?? existing?.itemId;
      setPreview(await previewRegistryItem(client, registryId, itemId === undefined ? { source } : { itemId }));
    } catch (error) {
      setPreview(null);
      setFailure(ownerRefusal(error));
    } finally {
      setWorking(null);
    }
  };

  /** The item moved on since it was read: show what it is now, with the sentence that says so. */
  const rereadExisting = async (registryId: string, itemId: string, sentence: string): Promise<void> => {
    try {
      const client = await createClient(connection);
      setPreview(await previewRegistryItem(client, registryId, { itemId }));
      setNote(sentence);
    } catch (error) {
      setPreview(null);
      setFailure(ownerRefusal(error));
    }
  };

  const add = async (): Promise<void> => {
    if (preview === null || draft === null) return;
    setWorking('add');
    setFailure(null);
    try {
      const client = await createClient(connection);
      const known = publish?.registryId ?? (draft.kind === 'existing' ? draft.registryId : undefined);
      const made =
        known === undefined ? await createRegistry(client, draft.kind === 'new' ? draft.name.trim() : '') : null;
      const registryId = made?.id ?? known ?? '';
      const registryName = made?.name ?? registries.find(candidate => candidate.id === registryId)?.name ?? '';
      const published =
        publish !== undefined
          ? await publishRegistryVersion(client, registryId, publish.itemId, preview.digest)
          : existing !== undefined
            ? await addExistingItem(client, registryId, existing.itemId, preview.version)
            : await addRegistryItem(client, registryId, { source, digest: preview.digest });
      if (made !== null && asDefault) await makeDefault(client, made.id).catch(() => undefined);
      setLanded({ registryId, registryName, published });
      onDone?.();
    } catch (error) {
      const refusal = ownerRefusal(error);
      if (existing !== undefined && refusal.previewAgain && draft.kind === 'existing') {
        await rereadExisting(draft.registryId, existing.itemId, refusal.sentence);
      } else setFailure(refusal);
    } finally {
      setWorking(null);
    }
  };

  const sameAs = preview?.sameAsVersion;
  useEffect(() => {
    if (!versionTools.makeCurrent || publish === undefined || sameAs === undefined) {
      setItemCurrent(null);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const item = await getSharedItem(await createClient(connection), publish.itemId);
        if (live) setItemCurrent(item.current);
      } catch {
        if (live) setItemCurrent(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [versionTools.makeCurrent, publish, sameAs, createClient, connection]);

  const makeSameCurrent = async (): Promise<void> => {
    if (publish === undefined || sameAs === undefined || itemCurrent === null) return;
    setWorking('current');
    setFailure(null);
    try {
      await makeVersionCurrent(await createClient(connection), publish.itemId, sameAs, itemCurrent);
      setMadeCurrent(sameAs);
      onDone?.();
    } catch (error) {
      setFailure(ownerRefusal(error));
    } finally {
      setWorking(null);
    }
  };

  useEffect(() => {
    if (existing === undefined || autoPreviewed.current || choice?.kind !== 'existing' || preview !== null) return;
    autoPreviewed.current = true;
    void runPreview();
  });

  const plan = draft === null ? null : previewPlan(draft, eligible);
  const readLabel = plan === null ? 'Preview' : previewButtonLabel(plan);
  const previewLabel = preview !== null ? 'Read again' : readLabel;
  const offerCurrent =
    versionTools.makeCurrent &&
    publish !== undefined &&
    preview?.sameAsVersion !== undefined &&
    itemCurrent !== null &&
    itemCurrent !== preview.sameAsVersion;
  const state = addState(preview, busy, offerCurrent);
  const title =
    publish !== undefined ? 'Publish update' : existing !== undefined ? 'Add to another registry' : 'Add to registry';
  const footer =
    preview === null || landed !== null || madeCurrent !== null ? undefined : (
      <Button
        type="button"
        variant="primary"
        busy={working === 'add'}
        busyLabel="Saving…"
        disabled={!state.enabled}
        onClick={() => void add()}
        data-registry-add=""
      >
        {publish === undefined ? 'Add to registry' : 'Publish update'}
      </Button>
    );

  return (
    <RegistrySheet
      name="add"
      title={title}
      subtitle={label}
      closeLabel={`Close ${title}`}
      onClose={onClose}
      footer={footer}
    >
      {landed !== null ? (
        <section className="flex min-w-0 flex-col gap-xs" role="status" data-registry-landed="">
          <p className="m-0 break-words text-cell font-semibold text-ok">
            {landed.registryName === ''
              ? `Saved as version ${landed.published.itemVersion}.`
              : `Saved to ${landed.registryName} as version ${landed.published.itemVersion}.`}
          </p>
          <p className="m-0 text-cell text-muted">{FROZEN_COPY_NOTE}</p>
          <Button type="button" onClick={onClose} data-registry-done="">
            Done
          </Button>
        </section>
      ) : madeCurrent !== null ? (
        <section className="flex min-w-0 flex-col gap-xs" role="status" data-registry-made-current="">
          <p className="m-0 break-words text-cell font-semibold text-ok">{currentDoneSentence(madeCurrent)}</p>
          <Button type="button" onClick={onClose} data-registry-done="">
            Done
          </Button>
        </section>
      ) : read.kind === 'loading' ? (
        <Loading kind="page" label="Reading your registries…" />
      ) : read.kind === 'failed' ? (
        read.refusal.sharingOff ? (
          <SharingOffPanel connection={connection} createClient={createClient} />
        ) : (
          <FailureLine sentence={read.refusal.sentence} again onAgain={() => void start()} againLabel="Try again" />
        )
      ) : (
        <>
          {publish === undefined ? (
            <form className="flex min-w-0 flex-col gap-sm" onSubmit={event => void runPreview(event)}>
              {eligible.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={pickerId} className="text-meta font-semibold text-muted">
                    Registry
                  </label>
                  <div data-registry-picker="">
                    <SelectBox
                      id={pickerId}
                      label="Registry"
                      value={choice?.kind === 'existing' ? choice.registryId : '__new'}
                      onChange={next =>
                        next === '__new'
                          ? choose({ kind: 'new', name: newName })
                          : choose({ kind: 'existing', registryId: next })
                      }
                      options={[
                        ...eligible.map(registry => ({
                          value: registry.id,
                          label: `${registry.name} · ${plural(registry.items.filter(item => item.withdrawnAt === undefined).length, 'item')}`,
                        })),
                        { value: '__new', label: 'A new registry…' },
                      ]}
                    />
                  </div>
                </div>
              ) : (
                <p className="m-0 text-cell text-muted">
                  {registries.length === 0
                    ? 'You have no registry yet. Name one to start.'
                    : 'It is in all your registries already. Name a new one.'}
                </p>
              )}
              {choice?.kind === 'new' ? (
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={nameId} className="text-meta font-semibold text-muted">
                    Name of the new registry
                  </label>
                  <input
                    id={nameId}
                    className="kt-input"
                    value={newName}
                    maxLength={120}
                    autoComplete="off"
                    onChange={event => {
                      setNewName(event.target.value);
                      setPreview(null);
                      setFailure(null);
                    }}
                    data-registry-new-name=""
                  />
                </div>
              ) : null}
              {problem === null ? null : (
                <p className="m-0 text-meta text-muted" data-registry-choice-problem="">
                  {problem}
                </p>
              )}
              <Button
                type="submit"
                variant={preview === null ? 'primary' : 'ghost'}
                size={preview === null ? 'md' : 'sm'}
                busy={working === 'preview'}
                busyLabel="Reading…"
                disabled={busy || problem !== null}
                data-registry-preview=""
              >
                {previewLabel}
              </Button>
            </form>
          ) : (
            <Button
              type="button"
              variant={preview === null ? 'primary' : 'ghost'}
              size={preview === null ? 'md' : 'sm'}
              busy={working === 'preview'}
              busyLabel="Reading…"
              disabled={busy}
              onClick={() => void runPreview()}
              data-registry-preview=""
            >
              {preview !== null ? 'Read again' : 'Preview'}
            </Button>
          )}
          {note === null ? null : (
            <p className="m-0 break-words text-cell text-fg" role="status" data-registry-notice="">
              {note}
            </p>
          )}
          {failure === null ? null : failure.sharingOff ? (
            <SharingOffPanel connection={connection} createClient={createClient} />
          ) : (
            <FailureLine
              sentence={failure.sentence}
              {...(failure.previewAgain ? { again: true, onAgain: () => void runPreview() } : {})}
            />
          )}
          {preview === null ? null : (
            <PreviewBlock preview={preview} showChanges={versionTools.changes && publish !== undefined} />
          )}
          {preview === null ? null : (
            <div className="flex min-w-0 flex-col gap-xs">
              <p className="m-0 text-cell text-muted">{FROZEN_COPY_NOTE}</p>
              {state.reason === null ? null : (
                <p className="m-0 text-cell text-muted" data-registry-add-reason="">
                  {state.reason}
                </p>
              )}
              {offerCurrent && sameAs !== undefined ? (
                <Button
                  type="button"
                  variant="primary"
                  busy={working === 'current'}
                  busyLabel="Making it current…"
                  disabled={busy}
                  onClick={() => void makeSameCurrent()}
                  data-registry-make-current={sameAs}
                >
                  {`Make version ${String(sameAs)} current`}
                </Button>
              ) : null}
              {versionTools.changes && publish !== undefined && preview.sameAsRetiredVersion !== undefined ? (
                <p
                  className="m-0 flex items-start gap-xs break-words text-cell text-warn"
                  role="status"
                  data-registry-same-as-retired={preview.sameAsRetiredVersion}
                >
                  <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                  {sameAsRetiredSentence(preview.sameAsRetiredVersion)}
                </p>
              ) : null}
            </div>
          )}
        </>
      )}
    </RegistrySheet>
  );
}

/** What would be frozen: where it was read from, what was left out, the warnings and every file. */
function PreviewBlock({
  preview,
  showChanges,
}: {
  readonly preview: SharedItemPreview;
  readonly showChanges: boolean;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Preview" data-registry-preview-block="">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="m-0 break-words font-mono text-cell text-fg">
          {revealHidden(preview.name)} · version {preview.version}
        </p>
        <p className="m-0 break-words text-meta text-muted">{revealHidden(preview.summary)}</p>
        <p className="m-0 break-all text-meta text-faint" data-registry-location="">
          Read from {revealHidden(preview.location)}
        </p>
        <p className="m-0 text-meta text-faint">{formatBytes(preview.size)}</p>
        {preview.updateNotice === undefined ? null : (
          <p className="m-0 break-words text-cell text-fg">{revealHidden(preview.updateNotice)}</p>
        )}
      </div>
      <WarningList warnings={preview.warnings} />
      {showChanges && preview.changes !== undefined ? (
        <ChangesView changes={preview.changes} heading="What changes from the current version" />
      ) : null}
      {preview.problems.length === 0 ? null : (
        <section className="flex min-w-0 flex-col gap-xs" aria-label="Left out" data-registry-problems="">
          <h4 className="m-0 text-meta font-semibold uppercase text-muted">Left out, and why</h4>
          <ul className="m-0 flex list-none flex-col gap-xs p-0">
            {preview.problems.map(problem => (
              <li key={`${problem.subject}:${problem.reason}`} className="break-words text-cell text-fg">
                <span className="font-mono">
                  <MarkedText text={problem.subject} />
                </span>
                : <MarkedText text={problem.reason} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <ReviewBody entries={preview.review} warnings={preview.warnings} installerView />
    </section>
  );
}
