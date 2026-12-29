/**
 * "YOUR ANSWER DID NOT COUNT", SAID WHEREVER THE PERSON IS.
 *
 * Two devices answer one question; the machine keeps one answer and the other press is refused. The device that lost used to say so only on a
 * card or a list that the person had already left, so they went away sure their answer counted. This is the one place that tells them: a small
 * line at the frame root, fixed under the top bar (it moves nothing and never covers the message box), kept until the person closes it.
 *
 * ONE FUNCTION WRITES THE WORDS ({@link notCountedWords}), so the rules stand once:
 *  - who answered is not always another device: a device by its name (or "another device" where its name is not known), the machine itself,
 *    a ferret by its name, or this device in another tab;
 *  - what they answered is said only for an answer that is a choice (an option, a permission, an allow or refuse). A password, a code and
 *    free words are never repeated: only WHO is said;
 *  - the title and the label are plain text: a ferret wrote them, so they are never drawn as a link or Markdown and are cut to one short line.
 *
 * The store is module state, shared by every caller on this page (Agenda's outbox, the requests window). Telling again with the same key
 * REPLACES the line, so there is never two lines for one item.
 */
import { X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useOptionalShell } from '../shell/context.tsx';

/** Who answered while this answer was on its way. */
export type NotCountedBy =
  | { readonly kind: 'device'; readonly name?: string | undefined }
  | { readonly kind: 'machine' }
  | { readonly kind: 'ferret'; readonly name: string }
  | { readonly kind: 'tab' };

/** What kind of answer it was: only a choice's own label is ever said again. */
export type NotCountedKind = 'choice' | 'permission' | 'setting' | 'secret' | 'code' | 'text';

export interface NotCounted {
  /** One line per key: the same key replaces the line. */
  readonly key: string;
  /** What the answer was to, as its title says it (plain text). */
  readonly about?: string | undefined;
  readonly by?: NotCountedBy | undefined;
  readonly kindOfAnswer?: NotCountedKind | undefined;
  /** What they answered ("Red"): said only where the kind is a choice, a permission or a setting. */
  readonly answer?: string | undefined;
  /**
   * Why it did not count when nobody else's answer is the reason: the request `changed` or was `withdrawn` while it stood, the daemon `refused` it
   * (`sentence` is its own words), or the line `lost` before it was answered and nobody knows.
   */
  readonly why?: 'changed' | 'withdrawn' | 'refused' | 'lost' | 'words' | undefined;
  /** The machine it is about: the line goes when this device no longer holds that machine, or while it is locked. */
  readonly daemon?: string | undefined;
  readonly sentence?: string | undefined;
  /** Told when the person closes the line (the other places that hold the same refusal let it go). */
  readonly onClose?: (() => void) | undefined;
}

const SAYS_ANSWER: ReadonlySet<NotCountedKind> = new Set(['choice', 'permission', 'setting']);
const SHORT = 80;

/** A ferret's or a person's words as one short line of plain text. */
const plain = (words: string): string => {
  const line = words.replaceAll(/\s+/gu, ' ').trim();
  return line.length > SHORT ? `${line.slice(0, SHORT - 1).trimEnd()}…` : line;
};

const whoWords = (by: NotCountedBy | undefined): string => {
  switch (by?.kind) {
    case 'device':
      return by.name === undefined || plain(by.name) === '' ? 'on another device' : `on ${plain(by.name)}`;
    case 'machine':
      return 'at the machine';
    case 'ferret':
      return `by ${plain(by.name)}`;
    case 'tab':
      return 'here, in another tab';
    default:
      return 'on another device';
  }
};

/** The one sentence. */
export function notCountedWords(facts: NotCounted): string {
  const about = facts.about === undefined || plain(facts.about) === '' ? '' : ` to “${plain(facts.about)}”`;
  const lead = `Your answer${about}`;
  switch (facts.why) {
    case 'changed':
      return `${lead} did not count. It changed, look again.`;
    case 'withdrawn':
      return `${lead} did not count. It was withdrawn.`;
    case 'refused':
      return facts.sentence === undefined || plain(facts.sentence) === ''
        ? `${lead} did not count.`
        : `${lead} did not count: ${plain(facts.sentence)}`;
    case 'words':
      return `Your answer${about} was taken, but the words you wrote beside it were not: it had already been answered the same way.`;
    case 'lost':
      return `Not sure your answer${about} arrived: the connection was lost. Look before you answer again.`;
    default: {
      const said =
        facts.answer !== undefined && plain(facts.answer) !== '' && SAYS_ANSWER.has(facts.kindOfAnswer ?? 'choice')
          ? `: ${plain(facts.answer)}`
          : '';
      return `${lead} did not count: already answered ${whoWords(facts.by)}${said}.`;
    }
  }
}

/** At most this many lines stand at once; the rest are counted and are in the Inbox. */
const MOST_SHOWN = 3;

interface Line {
  readonly key: string;
  readonly daemon: string | undefined;
  readonly words: string;
  readonly onClose: (() => void) | undefined;
}

let lines: readonly Line[] = [];
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Shows the line, or replaces the one with the same key. */
export function tellNotCounted(facts: NotCounted): void {
  const line: Line = { key: facts.key, daemon: facts.daemon, words: notCountedWords(facts), onClose: facts.onClose };
  lines = lines.some(each => each.key === facts.key)
    ? lines.map(each => (each.key === facts.key ? line : each))
    : [...lines, line];
  changed();
}

/** Takes the line away (somebody else closed the same refusal); `onClose` is not told. */
export function dismissNotCounted(key: string): void {
  if (!lines.some(each => each.key === key)) return;
  lines = lines.filter(each => each.key !== key);
  changed();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const snapshot = (): readonly Line[] => lines;

/** The lines, at the frame root. Nothing is drawn while there is none. */
export function NotCountedNotices() {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  const runtime = useOptionalShell()?.runtime;
  // A line that is about a machine this device no longer holds, or that is locked, goes with it (a primitive, so a change of either redraws).
  const away = (): string =>
    all
      .filter(line => line.daemon !== undefined && runtime !== undefined)
      .filter(
        line =>
          runtime?.daemons.get(line.daemon ?? '') === undefined || runtime?.lockedDaemons().includes(line.daemon ?? ''),
      )
      .map(line => line.key)
      .join('\n');
  const gone = useSyncExternalStore(runtime === undefined ? subscribe : runtime.subscribe, away, away);
  const standing = all.filter(line => !gone.split('\n').includes(line.key));
  if (standing.length === 0) return null;
  const shown = standing.slice(0, MOST_SHOWN);
  const more = standing.length - shown.length;
  return (
    <div className="fy-not-counted" data-not-counted="">
      {more > 0 ? (
        <p className="fy-not-counted__line" data-not-counted-more="" role="status">
          <span className="fy-not-counted__words">{`${more} more in the Inbox.`}</span>
        </p>
      ) : null}
      {shown.map(line => (
        <p className="fy-not-counted__line" data-not-counted-line={line.key} key={line.key} role="status">
          <span className="fy-not-counted__words">{line.words}</span>
          <button
            aria-label="Close this line"
            className="fy-not-counted__close"
            onClick={() => {
              line.onClose?.();
              dismissNotCounted(line.key);
            }}
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </p>
      ))}
    </div>
  );
}
