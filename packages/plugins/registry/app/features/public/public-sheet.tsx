import { useRef, useState } from 'react';
import { Copy, Fingerprint } from 'lucide-react';
import { Button } from '@ferretry/app/ui';
import type { OwnedRegistry } from '../../../contract/wire/index.ts';
import type { RegistryClientFactory } from '../registries/registries-api.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { RegistrySheet, FailureLine } from '../registries/registry-parts.tsx';
import { ownerRefusal } from '../registries/registries-model.ts';
import { QrSymbol } from '../registries/qr-symbol.tsx';
import { encodeQr } from '../../lib/qr.ts';
import { readPublicLink, setPublicVisibility } from './public-owner-api.ts';

const copyLink = (text: string): Promise<void> => navigator.clipboard.writeText(text);
export function PublicRegistrySheet({
  registry,
  connection,
  createClient: injected,
  onClose,
  onChanged,
  copyText = copyLink,
}: {
  readonly registry: OwnedRegistry;
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
  readonly copyText?: (text: string) => Promise<void>;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const [made, setMade] = useState<{ link: string; notice: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const published = useRef(registry.visibility === 'public');
  const locked = useRef(false);
  const publish = async (): Promise<void> => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const client = await createClient(connection);
      if (!published.current) {
        await setPublicVisibility(client, registry.id, 'public');
        published.current = true;
        onChanged?.();
      }
      setMade(await readPublicLink(client, registry.id));
    } catch (error) {
      setFailure(ownerRefusal(error).sentence);
    } finally {
      setBusy(false);
      locked.current = false;
    }
  };
  const copy = async (): Promise<void> => {
    if (made === null) return;
    try {
      await copyText(made.link);
      setCopied(true);
    } catch {
      setFailure('The link could not be copied. Select it and copy it yourself.');
    }
  };
  return (
    <RegistrySheet
      name="public-registry"
      title={made === null ? `Make ${registry.name} public` : `${registry.name} is public`}
      closeLabel="Close public sharing"
      onClose={onClose}
    >
      <p className="m-0 text-cell text-fg">
        Anyone with this link can read and install this registry. No code, no sign-in.
      </p>
      <p className="m-0 text-cell text-muted">Code plugins are never offered here.</p>
      <p className="m-0 text-cell text-muted">You can turn it off any time. Copies already taken stay.</p>
      {made === null ? (
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px] self-start"
          busy={busy}
          busyLabel="Making public…"
          onClick={() => void publish()}
          icon={<Fingerprint size={16} aria-hidden="true" />}
          data-public-confirm=""
        >
          {published.current ? 'Get public link' : 'Make public · confirm with passkey'}
        </Button>
      ) : (
        <>
          <PublicQr link={made.link} />
          <code
            className="block select-all break-all rounded-control border border-border bg-surface-2 p-2 font-mono text-meta text-fg"
            data-public-link=""
          >
            {made.link}
          </code>
          <p className="m-0 text-meta text-muted">{made.notice}</p>
          <Button
            type="button"
            variant="primary"
            className="min-h-[44px] self-start"
            onClick={() => void copy()}
            icon={<Copy size={16} aria-hidden="true" />}
            data-public-copy=""
          >
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <p className="m-0 text-meta text-muted">This link is shown here until you close the sheet.</p>
        </>
      )}
      {failure === null ? null : <FailureLine sentence={failure} />}
    </RegistrySheet>
  );
}

function PublicQr({ link }: { readonly link: string }) {
  try {
    const matrix = encodeQr(link);
    // theme-literal-ok: QR modules need a white plate in both themes.
    return (
      <div className="flex justify-center rounded-control border border-border bg-white p-3" data-public-qr="">
        <QrSymbol matrix={matrix} label="Public registry link" className="h-auto w-full max-w-[240px]" />
      </div>
    );
  } catch {
    return <p className="m-0 text-cell text-muted">The QR could not be drawn. Copy the link instead.</p>;
  }
}

export function PublicRegistryControl({
  registry,
  connection,
  createClient,
  onChanged,
}: {
  readonly registry: OwnedRegistry;
  readonly connection: DaemonConnection;
  readonly createClient: RegistryClientFactory;
  readonly onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stop = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await setPublicVisibility(await createClient(connection), registry.id, 'members');
      onChanged();
    } catch (error) {
      setFailure(ownerRefusal(error).sentence);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-xs" data-public-control="">
      <Button
        type="button"
        size="sm"
        className="min-h-[44px]"
        busy={busy}
        busyLabel="Stopping…"
        onClick={() => (registry.visibility === 'public' ? void stop() : setOpen(true))}
      >
        {registry.visibility === 'public' ? 'Stop sharing publicly' : 'Make public…'}
      </Button>
      {failure === null ? null : <FailureLine sentence={failure} />}
      {open ? (
        <PublicRegistrySheet
          registry={registry}
          connection={connection}
          createClient={createClient}
          onChanged={onChanged}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
