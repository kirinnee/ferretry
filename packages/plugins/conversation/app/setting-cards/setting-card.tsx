/**
 * THE SETTING CARD: a person said "my voice is too fast", the ferret ran `fy setting set voice.speed slower`, and this
 * stands under that row of the chat. It shows what this device holds now and what would come instead. NOTHING CHANGES until
 * the person presses, and then on this device alone; Undo puts back exactly the old value.
 *
 * Every word on it is this app's own (the declared setting's title, values and note): what the ferret wrote is only looked
 * up (`card-lines.ts`), never drawn. It starts nothing by itself — not when it is drawn, not after a reload, not on a second
 * device. An older card for the same setting, and one from long ago, is one line until it is opened again.
 *
 * A setting of the COMPUTER is another card (`computer-card.tsx`): the ferret's command changed it already, and its card says
 * what is so now and puts it back.
 */
import { SettingSwitch, useSettingsHere } from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { ArrowRight, Minus, Plus } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ConversationRowFyCommand } from '../../contract/index.ts';
import { rowFyCommands, useRowSlotPlace } from '../chat/row-slots.tsx';
import type { TranscriptEntry } from '../chat/transcript-entries.ts';
import {
  askedSettings,
  type AskedSetting,
  type CardLine,
  deviceState,
  keepLines,
  lineOf,
  movedBy,
  putBack,
  shown,
} from './card-lines.ts';
import { ComputerSettingCards } from './computer-card.tsx';
import { saysAChange } from './computer-lines.ts';
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
=======
import { mayWriteFiles } from './file-writes.ts';
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
import { keptChanges, type KeptChanges } from './kept-changes.ts';
import { isSuperseded, noteCard, subscribeToCards } from './newest-card.ts';

/** A request nobody pressed for this long is history: it folds, so an old chat does not ask again. */
const OLD_AFTER_MS = 12 * 60 * 60_000;
/** "Undo" takes the place of "Use": the second half of a double press, or a key held down, is not a press on it. */
const SECOND_PRESS_MS = 500;

/** The longest value the button says: a voice's whole name is wider than a phone, and it stands above the button anyway. */
const BUTTON_NAME = 24;

/** The card of one transcript row, inside a chat that said which ferret it draws; nothing for a row that asked for none. */
export function RowSettingCard({ entry }: { readonly entry: TranscriptEntry }) {
  const place = useRowSlotPlace();
  const commands = useMemo(() => rowFyCommands(entry).filter(command => command.words[0] === 'setting'), [entry]);
  // A command nobody can read (`fy setting set … "$(cat new.txt)"`) changed the computer all the same: its printed line says so.
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
  const told = useMemo(() => saysAChange(entry), [entry]);
=======
  // So may a call that wrote a file, which only the list of settings can tell.
  const told = useMemo(() => saysAChange(entry) || mayWriteFiles(entry), [entry]);
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
  if (place === null || (commands.length === 0 && !told)) return null;
  return <SettingRequestCard commands={commands} entry={entry} saidAt={entry.at} {...place} />;
}

/** What the commands ask for, as this app knows it on this machine; nothing when that is no setting at all. */
function SettingRequestCard({
  commands,
  entry,
  saidAt,
  daemon,
  ferret,
}: {
  readonly commands: readonly ConversationRowFyCommand[];
  readonly entry: TranscriptEntry;
  readonly saidAt: number | undefined;
  readonly daemon: string;
  readonly ferret: string;
}) {
  const settings = useSettingsHere(daemon);
  const asked = askedSettings(
    commands,
    settings.filter(here => here.decl.where === 'device'),
    ferret,
  );
  const computer = <ComputerSettingCards entry={entry} ferret={ferret} settings={settings} />;
  if (asked.length === 0) return computer;
  const began = commands.map(command => Date.parse(command.ts ?? '')).find(Number.isFinite);
  return (
    <>
      <SettingCard asked={asked} at={began ?? saidAt ?? 0} ferret={ferret} />
      {computer}
    </>
  );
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
  /** The height the card had when it was pressed: it keeps it while it is on screen, so nothing under it jumps. */
  const [height, setHeight] = useState<number>();
  const card = useRef<HTMLElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const focusNext = useRef(false);
  const lastPress = useRef(Number.NEGATIVE_INFINITY);
  const titleId = useId();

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

  // The button that was pressed gives way to the next one: a keyboard stays where it was.
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    action.current?.focus({ preventScroll: true });
  });

  const act = (run: () => void): void => {
    const since = now() - lastPress.current;
    lastPress.current = now();
    // A clock set back is not a second press.
    if (since >= 0 && since < SECOND_PRESS_MS) return;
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
  const use = (): void => act(() => record.keep(keepLines(offered, now())));
  const undo = (): void =>
    act(() => {
      const back = kept.flatMap(line => (line.state.kind === 'kept' ? [{ line, change: line.state.record }] : []));
      for (const { line, change } of back) putBack(line.asked.here, change);
      record.undone(back.map(each => each.change));
      setPicked({});
    });

  const heading = listed(asked.map(each => each.here.decl.title));
  if (waits && !pressed && !opened && (superseded || openedAt - at > OLD_AFTER_MS))
    return (
      <section
        aria-label={heading}
        className="fy-setting-card"
        data-setting-card="folded"
        data-transcript-density="chrome"
      >
        <div className="fy-setting-foot">
          <span className="fy-setting-quiet">
            {heading}: {superseded ? 'asked again further down' : 'asked a while ago, not changed'}
          </span>
          <Button
            className="fy-setting-press"
            onClick={() => {
              // At the end of a chat the opened card grows upwards, and "Use" stands where this button stood.
              lastPress.current = now();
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
  const forgets = kept.some(line => line.asked.here.binding?.kept?.() === false);
  const href = asked[0]?.here.href;
  const only = offered.length === 1 && asked.length === 1 ? offered[0] : undefined;
  const wanted = only === undefined ? undefined : targetText(only);
  return (
    <section
      aria-labelledby={titleId}
      className="fy-setting-card"
      data-setting-card={pressed ? 'kept' : waits ? 'offer' : 'still'}
      data-transcript-density="message"
      ref={card}
      {...(height === undefined ? {} : { style: { minHeight: height } })}
    >
      <header className="fy-setting-head">
        <b id={titleId}>{asked.length === 1 ? heading : `${String(asked.length)} settings`}</b>
        <span className="fy-setting-quiet">Only this device</span>
      </header>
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
      {/* Always in the page, so its change is heard; the words above are the ones to see. */}
      <p className="sr-only" role="status">
        {pressed ? `Changed on this device: ${kept.map(spoken).join(', ')}.` : ''}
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
        {href === undefined ? (
          <span />
        ) : (
          <RouteLink className="fy-setting-link" to={href}>
            Open in Settings
          </RouteLink>
        )}
        {pressed ? (
          <Button className="fy-setting-press" onClick={undo} ref={action}>
            Undo
          </Button>
        ) : waits ? (
          <Button
            className="fy-setting-press"
            disabled={offered.length === 0}
            onClick={use}
            ref={action}
            variant="primary"
          >
            {asked.length > 1
              ? 'Use these'
              : wanted === undefined || wanted.length > BUTTON_NAME
                ? 'Use it'
                : `Use ${wanted}`}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

const targetText = ({ asked, state }: CardLine): string =>
  state.kind === 'offer' || state.kind === 'already' ? shown(asked.here, state.target) : '';
const spoken = ({ asked, state }: CardLine): string =>
  state.kind === 'kept' ? `${asked.here.decl.title} ${shown(asked.here, state.now)}` : asked.here.decl.title;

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
        {!settled && (state.kind === 'offer' || state.kind === 'already') ? (
          <Steppers here={here} onMove={onMove} target={state.target} />
        ) : null}
        {named && open ? <SettingSwitch checked={chosen} labelledBy={nameId} onChange={onChoose} /> : null}
      </div>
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
