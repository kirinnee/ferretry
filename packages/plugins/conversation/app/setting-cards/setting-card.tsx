/**
 * THE SETTING CARD: a person said "my voice is too fast", the ferret ran `fy setting set voice.speed slower`, and this
 * stands under that row of the chat. It shows what this device holds now and what would come instead. NOTHING CHANGES until
 * the person presses, and then on this device alone; Undo puts back exactly the old value.
 *
 * Every word on it is this app's own (the declared setting's title, values and note): what the ferret wrote is only looked
 * up (`card-lines.ts`), never drawn. It starts nothing by itself — not when it is drawn, not after a reload, not on a second
 * device. An older card for the same setting, and one from long ago, is one line until it is opened again.
 */
import { SettingSwitch, useSettingsHere } from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { clockOfMinute, minutesOfTimes, readTimes } from '@ferretry/kernel/manifest';
import { ArrowRight, Minus, Plus } from 'lucide-react';
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ConversationRowFyCommand } from '../../contract/index.ts';
import {
  askedSettings,
  type AskedSetting,
  type CardLine,
  deviceState,
  keepEverywhere,
  keepLines,
  keepsEverywhere,
  lineOf,
  movedBy,
  putBack,
  putBackEverywhere,
  shown,
} from './card-lines.ts';
import { type KeptChange, keptChanges, type KeptChanges } from './kept-changes.ts';
import { isSuperseded, noteCard, subscribeToCards } from './newest-card.ts';

/** A request nobody pressed for this long is history: it folds, so an old chat does not ask again. */
const OLD_AFTER_MS = 12 * 60 * 60_000;
/**
 * For this long after ANY press that did something (Use, On all my devices, Undo, Open again) the card swallows every further click
 * inside it, the link to Settings too. A card changes its height and its buttons with a press, so a second tap at the same spot (a
 * double tap, a bounce, a key held down) would land on whatever has moved there: Undo, or the link out of the chat.
 */
const SWALLOW_MS = 1_000;

/** The longest value the button says: a voice's whole name is wider than a phone, and it stands above the button anyway. */
const BUTTON_NAME = 24;

/** What the commands ask for, as this app knows it on this machine; nothing when that is no setting at all. Loaded by `row-setting-card.tsx`. */
export function SettingRequestCard({
  commands,
  saidAt,
  daemon,
  ferret,
}: {
  readonly commands: readonly ConversationRowFyCommand[];
  readonly saidAt: number | undefined;
  readonly daemon: string;
  readonly ferret: string;
}) {
  const asked = askedSettings(commands, useSettingsHere(daemon), ferret);
  if (asked.length === 0) return null;
  const began = commands.map(command => Date.parse(command.ts ?? '')).find(Number.isFinite);
  return <SettingCard asked={asked} at={began ?? saidAt ?? 0} ferret={ferret} />;
}

/** Draws again when any of these settings changes, here or in another tab, or when the record does. */
function useLive(asked: readonly AskedSetting[], record: KeptChanges): void {
  // A plugin that starts or stops here gives or takes a binding: another set to listen to.
  const names = asked.map(({ here }) => `${here.decl.name} ${String(here.binding !== undefined)}`).join('\n');
  const held = useRef(asked);
  held.current = asked;
  const subscribe = useCallback(
    (changed: () => void) => {
      const stops = names === '' ? [] : held.current.map(({ here }) => here.binding?.subscribe(changed));
      return () => {
        for (const stop of stops) stop?.();
      };
    },
    [names],
  );
  const read = (): string => deviceState(held.current);
  useSyncExternalStore(subscribe, read, read);
  useSyncExternalStore(record.subscribe, record.snapshot, record.snapshot);
}

const listed = (titles: readonly string[]): string =>
  titles.length < 3 ? titles.join(' and ') : `${titles.slice(0, -1).join(', ')} and ${titles.at(-1) ?? ''}`;

/** The card itself; a suite hands it a record and a clock of its own. */
export function SettingCard({
  asked,
  at,
  ferret,
  record = keptChanges(),
  now = Date.now,
}: {
  readonly asked: readonly AskedSetting[];
  /** When it was asked for, in epoch ms. */
  readonly at: number;
  readonly ferret: string;
  readonly record?: KeptChanges;
  readonly now?: () => number;
}) {
  useLive(asked, record);
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  /** Lines switched off before the press. */
  const [left, setLeft] = useState<readonly string[]>([]);
  const [opened, setOpened] = useState(false);
  const [openedAt] = useState(now);
  const [failure, setFailure] = useState<string>();
  /** A write to the machine is on its way: nothing else on the card can be pressed meanwhile. */
  const [busy, setBusy] = useState(false);
  /** The quiet second after a press that did something: every click is swallowed, so the buttons LOOK resting too (and say so to a reader). */
  const [resting, setResting] = useState(false);
  /** The height the card had when it was pressed: it keeps it while it is on screen, so nothing under it jumps. */
  const [height, setHeight] = useState<number>();
  const card = useRef<HTMLElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const focusNext = useRef(false);
  const lastPress = useRef(Number.NEGATIVE_INFINITY);
  const titleId = useId();

  useEffect(() => {
    if (!resting) return;
    const timer = setTimeout(() => setResting(false), SWALLOW_MS);
    return () => clearTimeout(timer);
  }, [resting]);

  const names = asked.map(each => each.here.decl.name);
  const joined = names.join('\n');
  // Before the first paint, and drawn once more after every card of the same drawing has said its time: an older card is
  // never seen open first.
  const [, drawAgain] = useReducer((times: number) => times + 1, 0);
  useLayoutEffect(() => {
    noteCard(ferret, joined.split('\n'), at);
    drawAgain();
  }, [ferret, joined, at]);
  const superseded = useSyncExternalStore(
    subscribeToCards,
    () => isSuperseded(ferret, names, at),
    () => false,
  );

  const lines = asked.map(each =>
    lineOf(
      each,
      record.snapshot().find(change => change.card === each.card && change.name === each.here.decl.name),
      picked[each.here.decl.name],
    ),
  );
  const offered = lines.filter(line => line.state.kind === 'offer' && !left.includes(line.asked.here.decl.name));
  const kept = lines.filter(line => line.state.kind === 'kept');
  const waits = lines.some(line => line.state.kind === 'offer' || line.state.kind === 'looking');
  const pressed = kept.length > 0;
  // "On all my devices" is offered only where EVERY line of the card can be kept on the machine (the layout's), and only before a press.
  const everywhereOffer = !pressed && offered.length > 0 && keepsEverywhere(offered);
  const keptEverywhere = kept.some(line => line.state.kind === 'kept' && line.state.record.scope === 'everywhere');

  // The button that was pressed gives way to the next one: a keyboard stays where it was.
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    // Only where nobody else has it: a person who went on typing elsewhere while the machine answered keeps their keyboard.
    const holder = document.activeElement;
    if (holder === null || holder === document.body || card.current?.contains(holder) === true)
      action.current?.focus({ preventScroll: true });
  });

  /** Whether the last press that did something is so near that every click inside the card is swallowed (a clock set back is not near). */
  const swallowing = (): boolean => {
    const since = now() - lastPress.current;
    return since >= 0 && since < SWALLOW_MS;
  };
  /** Whether this press is swallowed; if not it is the press that did something, and the time starts here. */
  const doubled = (): boolean => {
    if (swallowing()) return true;
    lastPress.current = now();
    setResting(true);
    return false;
  };
  /** The card's root takes every click first (capture): inside the swallow time none of them reaches a button or the link. */
  const swallow = (event: MouseEvent<HTMLElement>): void => {
    if (!swallowing()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const act = (run: () => void): void => {
    if (doubled()) return;
    setFailure(undefined);
    // An old card the person is using stays open, also after Undo.
    setOpened(true);
    setHeight(card.current?.getBoundingClientRect().height);
    focusNext.current = true;
    try {
      run();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'It did not work. Nothing was changed.');
    }
  };
  /** The same, for a press that writes to the machine: it waits for the answer, and a refusal is a sentence on the card. */
  const actLater = (run: () => Promise<void>): void => {
    if (doubled()) return;
    setFailure(undefined);
    setOpened(true);
    setHeight(card.current?.getBoundingClientRect().height);
    setBusy(true);
    run()
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : 'It did not work. Nothing was changed.'),
      )
      .finally(() => {
        // Asked for together with the end of the wait: the button to focus is a disabled one until then.
        focusNext.current = true;
        setBusy(false);
      });
  };
  const use = (): void => act(() => record.keep(keepLines(offered, now())));
  const useEverywhere = (): void =>
    actLater(async () => {
      record.keep(await keepEverywhere(offered, now()));
    });
  const undo = (): void => {
    const back = kept.flatMap(line => (line.state.kind === 'kept' ? [{ line, change: line.state.record }] : []));
    if (!back.some(each => each.change.scope === 'everywhere')) {
      act(() => {
        for (const { line, change } of back) putBack(line.asked.here, change);
        record.undone(back.map(each => each.change));
        setPicked({});
      });
      return;
    }
    actLater(async () => {
      const done: KeptChange[] = [];
      try {
        for (const { line, change } of back) {
          if (change.scope === 'everywhere') await putBackEverywhere(line.asked.here, change);
          else putBack(line.asked.here, change);
          done.push(change);
        }
      } finally {
        // What was put back is marked so, also when a later line refused; the line that refused stays kept, with its sentence.
        if (done.length > 0) {
          record.undone(done);
          setPicked({});
        }
      }
    });
  };

  const heading = listed(asked.map(each => each.here.decl.title));
  if (waits && !pressed && !opened && (superseded || openedAt - at > OLD_AFTER_MS))
    return (
      <section
        aria-label={heading}
        className="fy-setting-card"
        onClickCapture={swallow}
        data-setting-card="folded"
        data-transcript-density="chrome"
      >
        <div className="fy-setting-foot">
          <span className="fy-setting-quiet">
            {heading}: {superseded ? 'asked again further down' : 'asked a while ago, not changed'}
          </span>
          <Button
            aria-disabled={resting || undefined}
            className="fy-setting-press"
            onClick={() => {
              // At the end of a chat the opened card grows upwards, and "Use" stands where this button stood.
              lastPress.current = now();
              setResting(true);
              setOpened(true);
            }}
            variant="quiet"
          >
            Open again
          </Button>
        </div>
      </section>
    );

  const notes = [
    ...new Set(lines.flatMap(({ asked: { here } }) => (here.decl.note === undefined ? [] : [here.decl.note]))),
  ];
  // A line kept on the machine for every device does not depend on what this browser stores.
  const forgets = kept.some(
    line =>
      line.state.kind === 'kept' &&
      line.state.record.scope !== 'everywhere' &&
      line.asked.here.binding?.kept?.() === false,
  );
  // Where it holds. A card with nothing to press says nothing of it for a setting that can also be kept for every device: the value
  // may be this device's own or the machine's, and the card cannot tell which.
  const scope = keptEverywhere
    ? 'All my devices'
    : everywhereOffer
      ? 'This device or all'
      : !pressed && offered.length === 0 && lines.some(line => line.asked.here.binding?.everywhere !== undefined)
        ? undefined
        : 'Only this device';
  const href = asked[0]?.here.href;
  const only = offered.length === 1 && asked.length === 1 ? offered[0] : undefined;
  const wanted = only === undefined ? undefined : targetText(only);
  return (
    <section
      aria-labelledby={titleId}
      className="fy-setting-card"
      onClickCapture={swallow}
      data-setting-card={pressed ? 'kept' : waits ? 'offer' : 'still'}
      data-resting={resting ? '' : undefined}
      data-transcript-density="message"
      ref={card}
      {...(height === undefined ? {} : { style: { minHeight: height } })}
    >
      <header className="fy-setting-head">
        <b id={titleId}>{asked.length === 1 ? heading : `${String(asked.length)} settings`}</b>
        {scope === undefined ? null : <span className="fy-setting-quiet">{scope}</span>}
      </header>
      {/* The link to Settings stands UNDER THE TITLE, a place no button ever takes: the buttons change with every press and the card changes
          its height, so a link beside them would sooner or later stand where the finger was a moment ago. */}
      {href === undefined ? null : (
        <div className="fy-setting-linkrow">
          <RouteLink aria-disabled={resting || undefined} className="fy-setting-link" to={href}>
            Open in Settings
          </RouteLink>
        </div>
      )}
      <ul className="fy-setting-lines">
        {lines.map(line => {
          const { name } = line.asked.here.decl;
          return (
            <Line
              key={name}
              line={line}
              named={asked.length > 1}
              settled={pressed}
              chosen={!left.includes(name)}
              onChoose={next => setLeft(all => (next ? all.filter(each => each !== name) : [...all, name]))}
              onMove={value => setPicked(all => ({ ...all, [name]: value }))}
            />
          );
        })}
      </ul>
      {notes.map(note => (
        <p className="fy-setting-note" key={note}>
          {note}
        </p>
      ))}
      {keptEverywhere ? (
        <p className="fy-setting-note">
          Kept on your computer for every device at this screen size. A device that chose its own keeps it.
        </p>
      ) : null}
      {/* Always in the page, so its change is heard; the words above are the ones to see. */}
      <p className="sr-only" role="status">
        {pressed
          ? `Changed on ${keptEverywhere ? 'all your devices' : 'this device'}: ${kept.map(spoken).join(', ')}.`
          : ''}
      </p>
      {forgets ? (
        <p className="fy-setting-note">This browser does not keep settings, so it holds until you reload.</p>
      ) : null}
      {failure === undefined ? null : (
        <p className="fy-setting-failure" role="alert">
          {failure}
        </p>
      )}
      <div className="fy-setting-foot">
        {pressed ? (
          <Button
            aria-disabled={resting || undefined}
            className="fy-setting-press fy-setting-undo"
            disabled={busy}
            onClick={undo}
            ref={action}
          >
            {busy ? 'Putting back…' : 'Undo'}
          </Button>
        ) : waits ? (
          <span className="fy-setting-keeps">
            {/* The filled button first, so it stands highest when a keyboard leaves little room. */}
            <Button
              aria-disabled={resting || undefined}
              className="fy-setting-press"
              disabled={offered.length === 0 || busy}
              onClick={use}
              ref={action}
              variant="primary"
            >
              {`${
                asked.length > 1
                  ? 'Use these'
                  : wanted === undefined || wanted.length > BUTTON_NAME
                    ? 'Use it'
                    : `Use ${wanted}`
              }${everywhereOffer ? ' here' : ''}`}
            </Button>
            {everywhereOffer ? (
              <Button
                aria-disabled={resting || undefined}
                className="fy-setting-press"
                disabled={busy}
                onClick={useEverywhere}
              >
                {busy ? 'Saving…' : 'On all my devices'}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
    </section>
  );
}

const targetText = ({ asked, state }: CardLine): string =>
  state.kind === 'offer' || state.kind === 'already' ? shown(asked.here, state.target) : '';
const spoken = ({ asked, state }: CardLine): string =>
  state.kind === 'kept' ? `${asked.here.decl.title}: ${shown(asked.here, state.now)}` : asked.here.decl.title;

function Line({
  line,
  named,
  settled,
  chosen,
  onChoose,
  onMove,
}: {
  readonly line: CardLine;
  /** The card has several settings: each line says which it is, and can be left out. */
  readonly named: boolean;
  /** The card was pressed: a line left out then only says what the device holds. */
  readonly settled: boolean;
  readonly chosen: boolean;
  readonly onChoose: (next: boolean) => void;
  readonly onMove: (value: string) => void;
}) {
  const { asked, state } = line;
  const { here } = asked;
  const nameId = useId();
  const open = !settled && state.kind === 'offer';
  const warning = open ? here.binding?.warning?.(state.target) : undefined;
  return (
    <li className="fy-setting-line" data-setting-line={state.kind} data-setting-name={here.decl.name}>
      <div className="fy-setting-pair">
        <span className="fy-setting-words">
          {named ? <span id={nameId}>{here.decl.title}</span> : null}
          {settled && state.kind === 'offer' ? (
            <span className="fy-setting-quiet">Left at {shown(here, state.now)}</span>
          ) : (
            <Words line={line} />
          )}
        </span>
        {!settled && (state.kind === 'offer' || state.kind === 'already') && here.decl.value.kind !== 'times' ? (
          <Steppers here={here} onMove={onMove} target={state.target} />
        ) : null}
        {named && open ? <SettingSwitch checked={chosen} labelledBy={nameId} onChange={onChoose} /> : null}
      </div>
      {/* Two fields do not fit beside the words at 390: they stand under them, the whole width. */}
      {!settled && (state.kind === 'offer' || state.kind === 'already') && here.decl.value.kind === 'times' ? (
        <TimesEditor onMove={onMove} target={state.target} />
      ) : null}
      {warning === undefined ? null : (
        <p className="fy-setting-note" data-tone="warn">
          {warning}
        </p>
      )}
      {open ? <Preview here={here} key={state.target} target={state.target} /> : null}
      {/* Its place is kept while the device looks, so nothing below moves when it is found. */}
      {state.kind === 'looking' && here.binding?.preview?.() !== undefined ? (
        <Button className="fy-setting-press fy-setting-preview" disabled variant="quiet">
          {here.binding.preview()?.label}
        </Button>
      ) : null}
    </li>
  );
}

function Words({ line: { asked, state } }: { readonly line: CardLine }): ReactNode {
  const { here } = asked;
  if (state.kind === 'off') return <span className="fy-setting-quiet">{here.owner} is off on this computer.</span>;
  if (state.kind === 'looking') return <span className="fy-setting-quiet">Still looking on this device…</span>;
  if (state.kind === 'unknown')
    return <span className="fy-setting-quiet">This device has none by that name. Pick one in Settings.</span>;
  const now = shown(here, state.now);
  if (state.kind === 'kept') return <b className="fy-setting-value">{now}</b>;
  if (state.kind === 'changed')
    return (
      <span className="fy-setting-quiet">Now {now}: it was changed again since, so there is nothing to undo here.</span>
    );
  if (state.kind === 'already')
    return (
      <span className="fy-setting-quiet">
        Already {now}
        {state.end ? ', as far as it goes' : ''}.
      </span>
    );
  return (
    <span className="fy-setting-change">
      <span className="sr-only">Now </span>
      <span className="fy-setting-quiet">{now}</span>
      <ArrowRight aria-hidden="true" size={14} />
      <span className="sr-only">, would be </span>
      <b className="fy-setting-value">{shown(here, state.target)}</b>
    </span>
  );
}

/** Quiet hours: the two times, each editable, so a wrong guess costs a touch and not another sentence. Nothing for `off`. */
function TimesEditor({ target, onMove }: { readonly target: string; readonly onMove: (value: string) => void }) {
  const fromId = useId();
  const untilId = useId();
  const span = minutesOfTimes(target);
  if (span === undefined) return null;
  const [from, until] = [clockOfMinute(span.start), clockOfMinute(span.end)];
  // An emptied field, or two equal times, is no window: the card keeps the one it had.
  const change = (start: string, end: string): void => {
    const next = readTimes(`${start}-${end}`);
    if (next !== undefined) onMove(next);
  };
  return (
    <span className="fy-setting-times">
      <label className="fy-setting-time" htmlFor={fromId}>
        From
        <input id={fromId} onChange={event => change(event.target.value, until)} type="time" value={from} />
      </label>
      <label className="fy-setting-time" htmlFor={untilId}>
        Until
        <input id={untilId} onChange={event => change(from, event.target.value)} type="time" value={until} />
      </label>
    </span>
  );
}

/** − and +: a wrong guess costs one tap, not another sentence. Nothing for a setting without an order. */
function Steppers({
  here,
  target,
  onMove,
}: {
  readonly here: AskedSetting['here'];
  readonly target: string;
  readonly onMove: (value: string) => void;
}) {
  const { value, title } = here.decl;
  const [less, more] = [movedBy(here, target, -1), movedBy(here, target, 1)];
  if (less === undefined || more === undefined || !('less' in value || 'more' in value || value.kind === 'number'))
    return null;
  const word = (side: 'less' | 'more'): string => (side in value ? (value as Record<typeof side, string>)[side] : side);
  return (
    <span className="fy-setting-steppers">
      <Button
        aria-label={`${title}: ${word('less')}`}
        className="fy-setting-press"
        disabled={less === target}
        onClick={() => onMove(less)}
      >
        <Minus aria-hidden="true" size={16} />
      </Button>
      <Button
        aria-label={`${title}: ${word('more')}`}
        className="fy-setting-press"
        disabled={more === target}
        onClick={() => onMove(more)}
      >
        <Plus aria-hidden="true" size={16} />
      </Button>
    </span>
  );
}

/** "Hear it": the value before it is set. It ends with the card, and with a change of the value (its key). */
function Preview({ here, target }: { readonly here: AskedSetting['here']; readonly target: string }) {
  const stop = useRef<(() => void) | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  useEffect(() => () => stop.current?.(), []);
  const previewer = here.binding?.preview?.();
  if (previewer === undefined) return null;
  const press = (): void => {
    stop.current?.();
    stop.current = undefined;
    if (playing) {
      setPlaying(false);
      return;
    }
    let over = false;
    setPlaying(true);
    const end = previewer.play(target, () => {
      over = true;
      stop.current = undefined;
      setPlaying(false);
    });
    if (over) end();
    else stop.current = end;
  };
  return (
    <Button className="fy-setting-press fy-setting-preview" onClick={press} variant="quiet">
      {playing ? 'Stop' : previewer.label}
    </Button>
  );
}
