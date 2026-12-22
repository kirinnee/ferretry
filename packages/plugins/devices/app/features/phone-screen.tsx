/**
 * ONE PHONE'S TAB: the phone centred at its own shape, the controls in a row above it, the machine's name under the title.
 *
 * Touch, swipes and keys go up the daemon's stream only while a person holds the phone ("Take over"): until then the screen
 * is a window, not a remote. Android shows Back / Home / Recents / Rotate, an iPhone or iPad Home / Side / Rotate / Shake, a Watch
 * its Crown and side button (`controlsFor`); a button its driver cannot press is greyed with the reason (the remotes contract names what each kind can do). On a phone-sized screen the row folds into one ⋯ menu.
 */
import { Badge, Button, Spinner } from '@ferretry/app/ui';
import { MoreVertical } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import type { PhoneView } from '../../contract/index.ts';
import { usePhoneStream } from '../hooks/use-phone-stream.ts';
import { controlsFor, KIND_WORDS, keyInput, type PhoneControl, phonePoint, touchInput } from '../lib/phone-model.ts';
import { TouchSlots } from '../lib/touch-slots.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { PhoneKey } from '@ferretry/plugin-remotes/contract';

export interface PhoneScreenProps {
  readonly client: PluginClient;
  readonly phone: PhoneView;
  readonly onTakeOver: () => void;
  readonly onHandBack: () => void;
  /** Back to the list of phones. */
  readonly onList: () => void;
}

export function PhoneScreen({ client, phone, onTakeOver, onHandBack, onList }: PhoneScreenProps) {
  const stream = usePhoneStream(client, phone);
  const slots = useRef(new TouchSlots());
  // Where each finger last was on the picture, so a lift in the bars still lifts it there.
  const lastAt = useRef(new Map<number, { readonly x: number; readonly y: number }>());
  const glass = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  // Several screens may watch one phone; only the one that took it over drives it (the daemon decides, and tells each screen).
  const held = phone.heldByYou;
  const heldElsewhere = phone.holder === 'person' && !held;
  const live = stream.state.state === 'live';
  const driving = held && live;
  // The picture's own size is the truth while it is moving (a rotation shows here before the list is read again).
  const shape = stream.picture ?? phone;

  const point = (event: PointerEvent): { readonly x: number; readonly y: number } | undefined => {
    const box = glass.current?.getBoundingClientRect();
    return box === undefined ? undefined : phonePoint(event, box, shape);
  };
  const touch = (action: 'down' | 'move' | 'up', event: PointerEvent): void => {
    const slot =
      action === 'down'
        ? slots.current.down(event.pointerId)
        : action === 'up'
          ? slots.current.up(event.pointerId)
          : slots.current.of(event.pointerId);
    if (slot === undefined) return;
    const at = point(event);
    if (at === undefined && action === 'down') {
      // A press in the bars beside the picture is not a touch: the finger is not down, so its number is given back.
      slots.current.up(event.pointerId);
      return;
    }
    if (at === undefined && action === 'move') return;
    const where = at ?? lastAt.current.get(slot) ?? { x: 0, y: 0 };
    if (action === 'up') lastAt.current.delete(slot);
    else lastAt.current.set(slot, where);
    stream.send(touchInput(action, slot, where));
  };
  const onKey = (event: KeyboardEvent): void => {
    const input = driving ? keyInput(event) : undefined;
    if (input === undefined) return;
    event.preventDefault();
    stream.send(input);
  };

  const press = (key: PhoneKey) => {
    stream.send({ t: 'key', key });
    setMenu(false);
  };
  const row = controlsFor(phone.kind);
  const greyed = row.filter(control => control.reason !== undefined);
  const takeover = held ? (
    <Button type="button" variant="primary" onClick={onHandBack} data-phone-hand-back="">
      Hand back
    </Button>
  ) : (
    <Button
      type="button"
      variant="primary"
      onClick={onTakeOver}
      disabled={!live || heldElsewhere}
      data-phone-take-over=""
    >
      Take over
    </Button>
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col" data-phone-screen={`${phone.worker}/${phone.id}`}>
      <header className="flex items-center gap-2 px-panel py-2">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 truncate text-body font-medium">{phone.name}</h2>
          <p className="m-0 truncate text-meta text-muted" data-phone-machine="">
            {phone.workerName} · {KIND_WORDS[phone.kind]}
          </p>
        </div>
        <Badge tone={held ? 'accent' : heldElsewhere ? 'pend' : live ? 'ok' : 'pend'}>
          {held ? 'You hold it' : heldElsewhere ? 'Held by another screen' : live ? 'Live' : 'Not live'}
        </Badge>
        <Button type="button" variant="ghost" size="sm" onClick={onList}>
          All phones
        </Button>
      </header>
      <div
        className="relative flex items-center gap-1 px-panel pb-2"
        role="toolbar"
        aria-label="Phone controls"
        data-phone-toolbar=""
      >
        <div className="flex min-w-0 flex-1 gap-1 max-sm:hidden">
          {row.map(control => (
            <ControlButton key={control.key} control={control} driving={driving} onPress={press} />
          ))}
        </div>
        <div className="flex-1 sm:hidden" />
        <div className="relative sm:hidden">
          <Button
            type="button"
            variant="ghost"
            aria-label="Phone controls"
            aria-expanded={menu}
            onClick={() => setMenu(open => !open)}
            icon={<MoreVertical size={16} aria-hidden="true" />}
          />
          {menu ? (
            <div className="kt-popover absolute right-0 top-full z-50 mt-1 flex flex-col gap-1 p-2" data-phone-menu="">
              {row.map(control => (
                <ControlButton key={control.key} control={control} driving={driving} onPress={press} />
              ))}
            </div>
          ) : null}
        </div>
        {takeover}
      </div>
      {greyed.length === 0 ? null : (
        <details className="px-panel pb-2 text-meta text-muted" data-phone-grey="">
          <summary className="cursor-pointer">Why are some buttons grey?</summary>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {greyed.map(control => (
              <li key={control.key}>
                <strong className="font-medium">{control.label}:</strong> {control.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="flex min-h-0 flex-1 items-center justify-center p-panel">
        {stream.picture === undefined ? (
          <PhoneWaiting state={stream.state} onRetry={stream.retry} />
        ) : (
          // The phone at its own shape: as tall as the tab allows, never wider than it.
          <div
            ref={glass}
            className="relative max-h-full max-w-full overflow-hidden rounded-panel border border-line bg-black"
            style={{
              aspectRatio: `${stream.picture.width} / ${stream.picture.height}`,
              height: '100%',
              touchAction: 'none',
            }}
            tabIndex={driving ? 0 : -1}
            role="application"
            aria-label={`${phone.name} screen${driving ? ', you are driving' : ''}`}
            data-phone-glass=""
            data-driving={driving ? '' : undefined}
            onPointerDown={event => {
              if (!driving) return;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              touch('down', event);
            }}
            onPointerMove={event => driving && touch('move', event)}
            onPointerUp={event => driving && touch('up', event)}
            onPointerCancel={event => driving && touch('up', event)}
            onKeyDown={onKey}
          >
            <img src={stream.picture.url} alt="" draggable={false} className="size-full select-none object-contain" />
            {live ? null : <PhoneWaiting state={stream.state} onRetry={stream.retry} overlay />}
          </div>
        )}
      </div>
    </section>
  );
}

function PhoneWaiting({
  state,
  onRetry,
  overlay = false,
}: {
  readonly state: ReturnType<typeof usePhoneStream>['state'];
  readonly onRetry: () => void;
  readonly overlay?: boolean;
}) {
  const box = overlay ? 'absolute inset-0 bg-black/60 text-white' : 'text-muted';
  if (state.state !== 'ended') {
    return (
      <div className={`${box} flex flex-col items-center justify-center gap-2 p-panel text-center`} role="status">
        <Spinner size={16} />
        <p className="m-0 text-cell">Connecting to the phone…</p>
      </div>
    );
  }
  return (
    <div
      className={`${box} flex flex-col items-center justify-center gap-3 p-panel text-center`}
      role="status"
      data-phone-ended=""
    >
      <p className="m-0 max-w-[34ch] text-cell leading-base">{state.sentence}</p>
      <Button type="button" variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** One button of the row: pressed only while a person drives, and greyed with its reason when this kind of phone cannot do it. */
function ControlButton({
  control,
  driving,
  onPress,
}: {
  readonly control: PhoneControl;
  readonly driving: boolean;
  readonly onPress: (key: PhoneKey) => void;
}) {
  const unavailable = control.reason !== undefined;
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={!driving || unavailable}
      title={control.reason}
      aria-label={unavailable ? `${control.label} (not available: ${control.reason})` : undefined}
      data-phone-key={control.key}
      data-unavailable={unavailable ? '' : undefined}
      onClick={() => onPress(control.key)}
    >
      {control.label}
    </Button>
  );
}
