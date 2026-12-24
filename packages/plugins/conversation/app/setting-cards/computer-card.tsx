/**
 * THE CARD OF A SETTING A FERRET CHANGED ON THE COMPUTER: what it is now, what it was, and "Put back …". It holds nothing of
 * its own: every device that shows the chat reads the file and says the same, so a value put back on the phone is said on the
 * desk too, and a card from last month says what is true today. It writes only on the person's press.
 */
import { Button, RouteLink } from '@ferretry/app/ui';
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import type { SettingHere } from '@ferretry/app';
import { valueLabel } from '@ferretry/kernel/manifest';
import type { TranscriptEntry } from '../chat/transcript-entries.ts';
import { useConversationClient } from '../client.ts';
import { useComputerFile } from './computer-file.ts';
import {
  type ChangedSetting,
  type ComputerChange,
  computerChanges,
  type ReadFile,
  stateOfChange,
} from './computer-lines.ts';

export function ComputerSettingCards({
  entry,
  settings,
}: {
  readonly entry: TranscriptEntry;
  readonly settings: readonly SettingHere[];
}) {
  const changes = useMemo(() => computerChanges(entry, settings), [entry, settings]);
  return changes.map(change => <ComputerSettingCard change={change} key={change.key} />);
}

/** The longest old value the button says; the box says it in any case ("was …"). */
const BUTTON_NAME = 24;

/** What stood there before, in words: the value a missing key means, or that nothing was set. */
const oldLabel = ({ here: { decl }, old }: ChangedSetting): string => {
  const word = old ?? decl.stored?.unset;
  return word === undefined ? 'not set' : valueLabel(decl, word);
};

export function ComputerSettingCard({ change: { file: path, settings, told } }: { readonly change: ComputerChange }) {
  const { file, look, undo } = useComputerFile(useConversationClient(), path);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [shown, setShown] = useState(told !== true);
  const titleId = useId();
  const card = useRef<HTMLElement>(null);
  const read = file === undefined || file === 'refused' ? undefined : file;
  const states = read === undefined ? [] : settings.map(setting => stateOfChange(setting, read).state);
  // A printed line alone is believed when the file says the same, or when this device can not look. Shown once, it stays.
  if (!shown) {
    if (file !== 'refused' && (read === undefined || !states.every(state => state === 'applied'))) return null;
    setShown(true);
  }
  const waits = read?.state === 'pending';
  const [first] = settings;
  const only = settings.length === 1 ? first : undefined;
  const back = only === undefined || only.here.decl.value.kind === 'text' ? undefined : oldLabel(only);
  const canUndo =
    read?.state === 'ok' &&
    states.every(state => state === 'applied') &&
    settings.every(each => each.old !== undefined);
  const press = async (run: () => Promise<void>): Promise<void> => {
    setFailure(undefined);
    setBusy(true);
    try {
      await run();
      // The button that was pressed goes away with what it did: a keyboard stays at this card.
      card.current?.focus({ preventScroll: true });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'It did not work. Nothing was put back.');
    }
    setBusy(false);
  };
  const notes = [...new Set(settings.flatMap(({ here }) => (here.decl.note === undefined ? [] : [here.decl.note])))];
  const href = settings.find(each => each.here.href !== undefined)?.here.href;
  return (
    <section
      aria-labelledby={titleId}
      className="fy-setting-card"
      data-setting-card={read === undefined ? 'reading' : waits ? 'waits' : canUndo ? 'applied' : 'still'}
      data-setting-place="computer"
      data-transcript-density="message"
      ref={card}
      tabIndex={-1}
    >
      <header className="fy-setting-head">
        <b id={titleId}>{only?.here.decl.title ?? `${String(settings.length)} settings`}</b>
        <span className="fy-setting-quiet">This computer</span>
      </header>
      <ul className="fy-setting-lines">
        {settings.map(setting => (
          <li className="fy-setting-line" data-setting-name={setting.here.decl.name} key={setting.here.decl.name}>
            <span className="fy-setting-words">
              {only === undefined ? <span>{setting.here.decl.title}</span> : null}
              <Words read={file} setting={setting} />
            </span>
          </li>
        ))}
      </ul>
      {notes.map(note => (
        <p className="fy-setting-note" key={note}>
          {note}
        </p>
      ))}
      {waits ? (
        <p className="fy-setting-note" data-tone="warn">
          It allows more than before, so it waits for you. Until you allow it, the old setting counts.
        </p>
      ) : read?.state === 'invalid' ? (
        <p className="fy-setting-note" data-tone="warn">
          {path} has a problem, so its last good version counts.
        </p>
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
        {file === 'refused' ? (
          <Button className="fy-setting-press" disabled={busy} onClick={() => void press(look)}>
            Show it
          </Button>
        ) : file === undefined || canUndo ? (
          <Button
            className="fy-setting-press"
            disabled={busy || !canUndo}
            onClick={() => void press(() => undo(settings))}
          >
            {back === undefined || back.length > BUTTON_NAME ? 'Undo' : `Undo: back to ${back}`}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function Words({
  setting,
  read,
}: {
  readonly setting: ChangedSetting;
  readonly read: ReadFile | 'refused' | undefined;
}): ReactNode {
  const { decl } = setting.here;
  if (read === undefined) return <span className="fy-setting-quiet">Reading it from the computer…</span>;
  if (read === 'refused')
    return <span className="fy-setting-quiet">This device could not read it from the computer.</span>;
  const { state, now } = stateOfChange(setting, read);
  if (decl.value.kind === 'text') return <TextWords now={now} old={setting.old} state={state} />;
  const label = now === undefined ? 'not set' : valueLabel(decl, now);
  if (state === 'back') return <span className="fy-setting-quiet">Back at {label}.</span>;
  if (state === 'other') return <span className="fy-setting-quiet">Now {label}: it was changed again since.</span>;
  return (
    <span className="fy-setting-change">
      <b className="fy-setting-value">{label}</b>
      {setting.old === undefined ? null : <span className="fy-setting-quiet">was {oldLabel(setting)}</span>}
    </span>
  );
}

/** A setting that is a whole text: what happened in a word, and both texts behind a press, because an Undo writes the old one. */
function TextWords({
  state,
  now,
  old,
}: {
  readonly state: ReturnType<typeof stateOfChange>['state'];
  readonly now: string | undefined;
  readonly old: string | null | undefined;
}) {
  return (
    <>
      <span className={state === 'applied' ? undefined : 'fy-setting-quiet'}>
        {state === 'applied'
          ? 'The text was changed.'
          : state === 'back'
            ? 'The old text is back.'
            : 'It was changed again since.'}
      </span>
      <FoldedText title="The text now" words={now ?? 'Nothing is written, so Ferretry’s own text counts.'} />
      {state !== 'applied' ? null : (
        <FoldedText
          title="The old text"
          words={
            old === undefined
              ? 'It was too long to keep here, so there is no Undo.'
              : (old ?? 'Nothing was written, so Ferretry’s own text counted.')
          }
        />
      )}
    </>
  );
}

const FoldedText = ({ title, words }: { readonly title: string; readonly words: string }) => (
  <details className="fy-setting-text">
    <summary>{title}</summary>
    <p>{words}</p>
  </details>
);
