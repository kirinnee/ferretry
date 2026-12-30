/**
 * The input card, fetched: finds the request an `input` ask points at and keeps it fresh.
 *
 * The request is read from the daemon, never from the ask (the ask holds no facts: they live in the daemon's RAM and
 * are re-observed after a restart). While the daemon is still re-observing the target (`observed` absent) the host
 * asks again every few seconds so Send comes back by itself. The last request read is kept: once it is sent the daemon
 * stops listing it, and the card must still say what happened rather than vanish.
 *
 * WHICH REQUEST. The ask carries the ferret and either the request id (`ref.request`) or its own card id (`ask`, the
 * request's `agendaItemId`), and the host binds that request and no other: two open requests with the same prompt are told apart by the id. An ask with
 * no id, or an id the ferret no longer lists, says the request is no longer open; it never binds another request.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { settleRequestComing, useRequestOnScreen, useViewPlace } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { listInputRequests } from '../../lib/input-api.ts';
import { titleWords } from '../../lib/input-card.ts';
import { InputOnScreenSchema } from '../../lib/input-on-screen.ts';
import type { InputRequest } from '../../../contract/index.ts';
import type { VaultClient } from '../../shell.tsx';
import { InputCard } from './input-card.tsx';
import { sayUnsure } from './unsure-line.tsx';

const INPUT_REFRESH_MS = 3_000;

export interface InputCardHostProps {
  readonly client: VaultClient;
  /** The value the ask list hands the `ask:input` renderer. */
  readonly value: unknown;
  readonly agentName?: string;
  readonly onDone?: () => void;
  /** Whether the card holds the view it is drawn in: see `InputCardProps.onHold`. */
  readonly onHold?: (holding: boolean, settled?: string) => void;
}

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'open'; readonly request: InputRequest }
  | { readonly kind: 'gone' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'failed'; readonly text: string };

/** Whether a listed request is the one this ask is the card of: the one whose id the ask carries. */
export function isAskRequest(
  request: InputRequest,
  ask: { readonly ref: { readonly [key: string]: unknown }; readonly ask?: string | undefined },
): boolean {
  if (typeof ask.ref.request === 'string') return request.id === ask.ref.request;
  return ask.ask !== undefined && request.agendaItemId === ask.ask;
}

export function InputCardHost({ client, value, agentName, onDone, onHold }: InputCardHostProps) {
  const ask = InputOnScreenSchema.safeParse(value);
  const ferret = ask.success ? ask.data.ferret : undefined;
  const isAsk = ask.success;
  const askRequest = ask.success && typeof ask.data.ref.request === 'string' ? ask.data.ref.request : undefined;
  const askCard = ask.success ? ask.data.ask : undefined;
  const name = agentName ?? (ask.success ? ask.data.ferretName : undefined);
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const settled = useRef(false);
  const place = useRef<HTMLDivElement | null>(null);

  // THE ONE CARD: once this card has really READ its request (not while it loads, is gone or failed), it tells the shell this
  // ask is on the page, so the Requests window does not draw it a second time; a tap on the ask's notice brings THIS card
  // into view instead. Given back when the card goes.
  const viewPlace = useViewPlace();
  useRequestOnScreen(
    viewPlace?.daemon,
    read.kind === 'open' ? read.request.agendaItemId : undefined,
    () => {
      const card = place.current;
      if (card === null) return;
      card.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      card.querySelector<HTMLElement>('input, textarea, select, button')?.focus({ preventScroll: true });
    },
    // The card's own words are the title of the ask's page, in place of the list's fixed sentence.
    read.kind === 'open' ? titleWords(read.request, name ?? 'The ferret') : undefined,
  );

  // The ask's page said this card was coming: it will not come when the request is gone, cannot be read here, or the read failed.
  useEffect(() => {
    if (viewPlace === null || askCard === undefined) return;
    if (read.kind === 'gone' || read.kind === 'unreadable' || read.kind === 'failed')
      settleRequestComing(viewPlace.daemon, askCard);
  }, [read.kind, viewPlace, askCard]);

  const refresh = useCallback(async (): Promise<void> => {
    if (ferret === undefined || !isAsk || settled.current) return;
    try {
      const listed = await listInputRequests(client, ferret);
      const open = listed.find(
        each =>
          each.kind === 'open' &&
          isAskRequest(each.request, {
            ref: askRequest === undefined ? {} : { request: askRequest },
            ask: askCard,
          }),
      );
      const unreadable = listed.find(each => each.kind === 'unreadable' && each.id === askRequest);
      setRead(previous =>
        open?.kind === 'open'
          ? { kind: 'open', request: open.request }
          : unreadable !== undefined && previous.kind !== 'open'
            ? { kind: 'unreadable' }
            : previous.kind === 'open'
              ? previous
              : { kind: 'gone' },
      );
    } catch (cause) {
      setRead(previous =>
        previous.kind === 'open'
          ? previous
          : { kind: 'failed', text: cause instanceof Error ? cause.message : String(cause) },
      );
    }
  }, [client, ferret, isAsk, askRequest, askCard]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), INPUT_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!ask.success) return null;
  if (read.kind === 'failed')
    return (
      <p className="m-0 text-ui text-err" role="alert">
        Could not read this request: {read.text}
      </p>
    );
  if (read.kind === 'unreadable')
    return (
      <p className="m-0 text-ui text-warn" data-input-unreadable="" role="status">
        This request needs a newer version of the app. Reload the app to answer it.
      </p>
    );
  if (read.kind === 'gone')
    return (
      <p className="m-0 text-ui text-muted" data-input-gone="" role="status">
        This request is closed. There is nothing to fill in any more.
      </p>
    );
  if (read.kind === 'loading') return <Loading compact kind="page" label="Reading the request…" />;
  return (
    <div data-input-card-place="" ref={place}>
      <InputCard
        client={client}
        embedded
        onDone={() => {
          settled.current = true;
          onDone?.();
        }}
        onRefresh={() => void refresh()}
        {...(onHold === undefined ? {} : { onHold })}
        {...(viewPlace === null
          ? {}
          : {
              onUnsure: words => sayUnsure({ daemon: viewPlace.daemon, request: read.request.id, words }),
            })}
        request={read.request}
        {...(name === undefined ? {} : { agentName: name })}
      />
    </div>
  );
}
