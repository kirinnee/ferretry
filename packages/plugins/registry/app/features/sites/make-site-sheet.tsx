/** Review one immutable preview, then save those exact bytes in this browser's chosen folder. */
import { useId, useRef, useState } from 'react';
import { Button } from '@ferretry/app/ui';
import { type MakeSitePreview, SiteNamespaceSchema } from '../../../contract/wire/registry-site.ts';
import type { OwnedRegistry } from '../../../contract/wire/index.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { DaemonConnection } from '../../lib/machine.ts';
import type { RegistryClientFactory } from '../registries/registries-api.ts';
import { FailureLine, RegistrySheet } from '../registries/registry-parts.tsx';
import { browserDirectoryPicker, type SiteDirectoryPicker, writeSiteFolder } from './site-folder.ts';
import { previewSite } from './sites-api.ts';
import { namespaceProblem, reviewFiles, siteCommand, siteFailure } from './sites-model.ts';

export interface MakeSiteSheetProps {
  readonly connection: DaemonConnection;
  readonly registry: Pick<OwnedRegistry, 'id' | 'name'>;
  readonly createClient?: RegistryClientFactory;
  readonly onClose: () => void;
  /** Test seams: false models a browser without a folder picker. */
  readonly pickDirectory?: SiteDirectoryPicker | false;
  readonly copyText?: (text: string) => Promise<void>;
}

export function MakeSiteButton(props: Omit<MakeSiteSheetProps, 'onClose'> & { readonly disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" disabled={props.disabled} onClick={() => setOpen(true)} data-make-site="">
        Make a site
      </Button>
      {open ? <MakeSiteSheet {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function MakeSiteSheet({
  connection,
  registry,
  createClient: injected,
  onClose,
  pickDirectory,
  copyText,
}: MakeSiteSheetProps) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const picker = pickDirectory === false ? undefined : (pickDirectory ?? browserDirectoryPicker());
  const namespaceId = useId();
  const helpId = useId();
  const [namespace, setNamespace] = useState('');
  const [preview, setPreview] = useState<MakeSitePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [names, setNames] = useState<readonly string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const review = async (): Promise<void> => {
    if (lock.current) return;
    const problem = namespaceProblem(namespace);
    if (problem !== null) {
      setFailure(problem);
      return;
    }
    lock.current = true;
    setBusy(true);
    setFailure(null);
    try {
      setPreview(
        await previewSite(await createClient(connection), {
          registryId: registry.id,
          namespace: SiteNamespaceSchema.parse(namespace),
        }),
      );
    } catch (error) {
      setFailure(siteFailure(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const save = async (): Promise<void> => {
    if (preview === null || picker === undefined || lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    setNames([]);
    setNotice(null);
    setSaved(false);
    let chosen = false;
    try {
      const directory = await picker({ mode: 'readwrite' });
      chosen = true;
      const result = await writeSiteFolder(directory, preview.files);
      if (!result.ok) {
        setFailure(result.sentence);
        setNames(result.names);
      } else {
        setNotice(`Saved ${result.files.length} files in ${directory.name}`);
        setSaved(true);
      }
    } catch (error) {
      if (!chosen && error instanceof Error && error.name === 'AbortError') setNotice('No folder chosen.');
      else
        setFailure(
          chosen
            ? 'The save stopped. Some files may have been saved. Check the folder before trying again.'
            : 'This browser could not open that folder. Try again.',
        );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const copy = async (): Promise<void> => {
    if (preview === null) return;
    setNotice(null);
    setFailure(null);
    try {
      await (copyText ?? (text => navigator.clipboard.writeText(text)))(siteCommand(registry.name, preview.namespace));
      setNotice('Command copied. Replace <folder> with an empty folder’s path.');
      setFailure(null);
    } catch {
      setFailure('The command could not be copied. Select it and copy it.');
    }
  };
  const feedback = (
    <>
      {failure === null ? null : <FailureLine sentence={failure} />}
      {names.length === 0 ? null : (
        <ul className="m-0 break-all pl-panel font-mono text-meta text-err" aria-label="Files in the way">
          {names.map(name => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
      {notice === null ? null : (
        <p className="m-0 break-words text-cell text-fg" role="status" data-site-result="">
          {notice}
        </p>
      )}
      {notice?.startsWith('Saved ') ? (
        <p className="m-0 text-meta text-muted">
          For the five hosting steps, see “Putting the folder on a static host” in the Registry guide
          (docs/registry.md).
        </p>
      ) : null}
    </>
  );

  return (
    <RegistrySheet
      name="make-site"
      title={`Make a site from ${registry.name}`}
      subtitle="Review every file. Then save the folder you can put on a static host."
      closeLabel="Close Make a site"
      onClose={onClose}
      touchControls
      footer={
        preview === null ? (
          <Button
            type="submit"
            form={namespaceId}
            variant="primary"
            busy={busy}
            busyLabel="Reviewing…"
            disabled={busy}
            data-site-review=""
          >
            Review
          </Button>
        ) : picker === undefined ? undefined : (
          <div className="flex flex-col gap-xs">
            {feedback}
            <p className="m-0 text-cell font-semibold text-fg">Saves on this device</p>
            {saved ? (
              <>
                <Button type="button" variant="primary" onClick={onClose} data-site-done="">
                  Done
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  busy={busy}
                  busyLabel="Saving…"
                  disabled={busy}
                  onClick={() => void save()}
                  data-site-save=""
                >
                  Save again…
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="primary"
                busy={busy}
                busyLabel="Saving…"
                disabled={busy}
                onClick={() => void save()}
                data-site-save=""
              >
                Choose folder and save
              </Button>
            )}
            <p className="m-0 text-meta text-muted">This browser cannot detect symlinks.</p>
          </div>
        )
      }
    >
      {preview === null ? (
        <form
          id={namespaceId}
          className="flex min-w-0 flex-col gap-xs"
          onSubmit={event => {
            event.preventDefault();
            void review();
          }}
        >
          <label htmlFor={`${namespaceId}-input`} className="text-cell font-semibold text-fg">
            Your namespace
          </label>
          <p id={helpId} className="m-0 text-meta text-muted">
            Use a name you own, for example io.github.&lt;your name&gt;.
          </p>
          <input
            id={`${namespaceId}-input`}
            className="kt-input"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="io.github.yourname"
            aria-describedby={helpId}
            value={namespace}
            disabled={busy}
            onChange={event => {
              setNamespace(event.target.value);
              setFailure(null);
            }}
            data-site-namespace=""
          />
        </form>
      ) : (
        <div className="flex min-w-0 flex-col gap-sm" data-site-preview="">
          <p className="m-0 text-cell font-semibold text-fg">
            {preview.servers} servers · {preview.files.length} files · {preview.namespace}
          </p>
          <p className="m-0 text-cell text-muted">
            Skills are not in this format. The signed file (ferretry-registry.json) carries them.
          </p>
          <p className="m-0 text-meta text-muted">
            {preview.carriedOnlyBySignedFile} {preview.carriedOnlyBySignedFile === 1 ? 'item' : 'items'} carried only by
            the signed file.
          </p>
          {preview.leftOut.map(item => (
            <p key={`${item.kind}/${item.name}/${item.reason}`} className="m-0 break-words text-cell text-warn">
              Not in this site: {item.name} — {item.reason}
            </p>
          ))}
          {reviewFiles(preview.files).map(file => (
            <section
              key={file.path}
              className="flex min-w-0 flex-col gap-xs"
              data-site-file={file.path}
              aria-label={`Full contents of ${file.path}`}
            >
              <h4 className="m-0 break-all font-mono text-cell font-semibold text-fg">{file.path}</h4>
              <pre
                className="kt-code-block m-0 max-h-64 overflow-auto rounded-panel border border-border-soft bg-surface-2 p-panel font-mono text-meta text-fg"
                // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users must be able to scroll every file in full.
                tabIndex={0}
              >
                <code>{file.text}</code>
              </pre>
            </section>
          ))}
          <div>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setFailure(null);
                setNames([]);
                setNotice(null);
              }}
            >
              Change namespace
            </Button>
          </div>
          {picker !== undefined ? null : (
            <section className="flex min-w-0 flex-col gap-xs" data-site-command="">
              <p className="m-0 text-cell font-semibold text-fg">Saves on this device</p>
              {feedback}
              <p className="m-0 text-cell text-muted">This browser cannot save into a folder.</p>
              <p className="m-0 text-meta text-muted">
                Run this on the device where you want the files. Replace &lt;folder&gt; with an empty folder’s path.
              </p>
              <pre className="kt-code-block m-0 whitespace-pre-wrap break-all rounded-panel bg-surface-2 p-panel font-mono text-meta text-fg">
                <code>{siteCommand(registry.name, preview.namespace)}</code>
              </pre>
              <div>
                <Button type="button" variant="primary" onClick={() => void copy()} data-site-copy="">
                  Copy
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
      {preview === null ? feedback : null}
    </RegistrySheet>
  );
}
