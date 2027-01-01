/**
 * RULES, a tab of a ferret's side panel (`ferret.side`) like Terminal and Browser: the standing words the ferret kept from the owner
 * (`fy agenda rule add`), one card each. The sentence is large; under it, small, its number with who wrote it, and the day in Pacific (the whole
 * time is its title): side by side where there is room, else two lines. At their end a Change (one text field, 2,000 characters) and a Remove that asks once, both quieter than the sentence.
 * Two lists, never one: on top what the ferret wrote down and the owner has not confirmed, each with an Approve (and one for all of them when there
 * are two or more: it takes what is on the screen); under it what is in force. Only Approve goes away with the yes: Change and Remove stay on every
 * rule. A card that waits says so itself, for its heading may have scrolled away. After each act the list is what the daemon answered; a refusal is drawn as the
 * owner's sentence when the page words that refusal (by its code, see `refusalText`), otherwise
 * as the daemon wrote it. The lists are read again whenever the ferret’s asks change.
 *
 * NO YES TO WORDS NOBODY READ: after an Approve its card leaves and the next one stands where it stood. So an Approve, and the one for all, counts only
 * when it stood still for half a second and its rule is as it was when it was opened (`SurePresses`); a press that does not count says so.
 *
 * ONE FERRET'S RULES, never a list over all of them. Without a rule the tab says so in one line. A damaged rules file is said here with what to do,
 * and marked on the tab while the tab is shut (`rules-watch.tsx`).
 *
 * A rule's words are DATA: they are drawn as plain text in a card of their own, never as markup, never as a heading or a second rule.
 */
import { SurePresses } from '@ferretry/app';
import { Button, Loading, revealInScroller, Textarea } from '@ferretry/app/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { RULE_MOVED_CODE, RULE_TOO_LONG_CODE, type Rule } from '../../../contract/rules.ts';
import { changeRule, RULE_WORDS_MAX, type RuleChange, type RuleRow, type RulesClient } from './rules-api.ts';
import { useRules } from './use-rules.ts';

export interface RulesBoxesProps {
  /** Present on the one item the ferret chose; old rules fold when there are more than three. */
  readonly item?: string;
  readonly client: RulesClient;
  readonly ferret: string;
}

const DAY = { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', year: 'numeric' } as const;
const PACIFIC_DAY = new Intl.DateTimeFormat('en-US', DAY);
const PACIFIC_TIME = new Intl.DateTimeFormat('en-US', {
  ...DAY,
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** "Dec 24, 2026" and "Dec 24, 2026, 2:30 PM PST", always Pacific; a stamp that is not a date is shown as it came. */
export function pacific(at: string): { readonly day: string; readonly time: string } {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return { day: at, time: at };
  return { day: PACIFIC_DAY.format(date), time: PACIFIC_TIME.format(date) };
}

/** The one `source` the daemon sends for words it found whole in a message the owner really sent: the contract's own value. */
const OWNER_SOURCE = 'owner-message' satisfies Rule['source'];

/** Whose the words of a rule in force are, in the short line its card carries. */
export function whoWrote(rule: RuleRow): string {
  if (rule.writtenBy === 'owner') return 'Set by you';
  if (rule.source === OWNER_SOURCE) return 'In your words';
  return 'Approved by you';
}

/** Zero-width and direction-control characters: invisible, and a right-to-left override turns the rest of the card backwards. */
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** The rule's words as they are drawn: whole, but for the invisible characters. */
export const shownWords = (words: string): string => words.replace(INVISIBLE, '');

/**
 * The sentence a refused change shows the OWNER. A ferret reads the daemon's own sentences; the owner reads these, chosen by the
 * refusal's CODE (`DaemonCallError.code`) and never by its words. A refusal with no sentence of its own here is drawn as the daemon wrote it.
 */
export function refusalText(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === RULE_TOO_LONG_CODE)
    return `Not saved. Write one plain line of at most ${String(RULE_WORDS_MAX)} characters.`;
  if (code === RULE_MOVED_CODE) return 'Nothing was approved: a rule changed since you looked. This is the list now.';
  return error instanceof Error ? error.message : String(error);
}

/** What the owner reads when the rules file cannot be read: what is wrong, then the file and the two things that work (tried on a real state port: a change is refused, the file is left as it is). */
const DAMAGED = 'This ferret’s rules cannot be read, so none of them counts now.';
const damagedHelp = (ferret: string): string =>
  `The file is state/asks/rules/${ferret}.json in the Ferretry home. Fix it, or move it away to start with no rules.`;

type Row = { readonly id: string } & ({ readonly mode: 'edit'; readonly text: string } | { readonly mode: 'confirm' });

/** Save and Cancel, or the two answers to Remove, come into view whole with what was opened: at the foot of a phone they stood under the edge. */
const showWhole = (part: HTMLElement | null): void => {
  if (part !== null) revealInScroller(part);
};

/** Keep is the button that has the focus when a Remove asks, so a stray Enter keeps the rule. */
const focusKeep = (box: HTMLElement | null): void => {
  box?.querySelector<HTMLElement>('[data-keep]')?.focus();
  showWhole(box);
};

/** The box that Change opens takes the focus, so a keyboard or a screen reader starts typing at once. */
const focusField = (box: HTMLTextAreaElement | null): void => {
  box?.focus();
};

/** What a refused Approve all is said under: no rule has this number. */
const ALL = 'all';

/** Where the focus goes back to once the row it was in closes, or stays shut: the row's own button, its box, or its Keep. */
interface Back {
  readonly id: string;
  readonly to: 'row' | 'field' | 'keep';
}

export function RulesBoxes({ client, ferret, item }: RulesBoxesProps) {
  const { read, take, again } = useRules(client, ferret);
  /** The one rule being changed or asked about; the others stay as they are. */
  const [row, setRow] = useState<Row | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** The person's own acts that took: the list they read after one is the list they have open, and no change behind their back. */
  const [acts, setActs] = useState(0);
  /** The sentence of the last refusal, shown with the rule it concerns. */
  const [refusal, setRefusal] = useState<{ readonly id: string; readonly text: string } | undefined>(undefined);
  const wordsId = useId();
  const box = useRef<HTMLDivElement>(null);
  /** Set by every act that closes or fails a row; the effect below moves the focus once the page has settled. */
  const back = useRef<Back | undefined>(undefined);

  // A closed row, a refused save and a Keep must not drop the focus on the page body: the keyboard would start again from the top.
  useEffect(() => {
    const want = back.current;
    if (want === undefined || busy) return;
    const mine = [...(box.current?.querySelectorAll<HTMLElement>('[data-rule]') ?? [])].find(
      each => each.getAttribute('data-rule') === want.id,
    );
    if (want.to === 'row' && row !== undefined) return;
    back.current = undefined;
    const target = mine?.querySelector<HTMLElement>(
      want.to === 'field' ? 'textarea' : want.to === 'keep' ? '[data-keep]' : '[data-rule-acts] button',
    );
    (target ?? box.current)?.focus();
  });

  const act = useCallback(
    async (change: RuleChange): Promise<void> => {
      const id = change.action !== 'approve' ? change.id : change.ids.length === 1 ? (change.ids[0] ?? ALL) : ALL;
      // After a yes the person goes on with the next rule that waits. The approved one may stand far below: to follow it would scroll the page away.
      const waits = [...(box.current?.querySelectorAll('[data-rules-waiting] [data-rule]') ?? [])].map(each =>
        each.getAttribute('data-rule'),
      );
      const at = change.action === 'approve' ? waits.indexOf(id) : -1;
      const next = at < 0 ? undefined : (waits[at + 1] ?? waits[at - 1]);
      setBusy(true);
      setRefusal(undefined);
      try {
        take(await changeRule(client, ferret, change));
        setActs(before => before + 1);
        back.current = { id: next ?? id, to: 'row' };
        setRow(undefined);
      } catch (error) {
        back.current = { id, to: change.action === 'replace' ? 'field' : change.action === 'drop' ? 'keep' : 'row' };
        // The list has moved on: the sentence stands over the one that is read now, for the rule itself may be gone.
        const moved = change.action === 'approve';
        setRefusal({ id: moved ? ALL : id, text: refusalText(error) });
        if (moved) again();
      } finally {
        setBusy(false);
      }
    },
    [client, ferret, take, again],
  );

  if (item !== undefined && (typeof read === 'string' || read.agendaItem !== item)) return null;
  if (read === 'reading') return <Loading kind="panel" label="Reading the rules…" />;
  if (read === 'unread')
    return (
      <div className="flex min-w-0 flex-col items-start gap-3 p-4" data-rules-unread="">
        <p className="m-0 min-w-0 text-cell leading-base text-muted" role="alert">
          The rules of this ferret could not be read.
        </p>
        <Button className="min-h-[44px]" onClick={again} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  const { waiting, inForce } = read;

  const turnTo = (next: Row): void => {
    setRefusal(undefined);
    setRow(next);
  };
  const leave = (id: string): void => {
    back.current = { id, to: 'row' };
    setRow(undefined);
    setRefusal(undefined);
  };

  const card = (waits: boolean) => (rule: RuleRow) => {
    const editing = row?.id === rule.id && row.mode === 'edit';
    const asking = row?.id === rule.id && row.mode === 'confirm';
    const words = `${wordsId}-${rule.id}`;
    const written = pacific(rule.at);
    const old = waits ? inForce.find(each => each.id === rule.replaces) : undefined;
    return (
      <li
        className="flex min-w-0 flex-col gap-3 rounded-panel border border-solid border-border-soft bg-surface p-4"
        data-rule={rule.id}
        key={rule.id}
      >
        <div className="flex min-w-0 flex-col gap-1">
          {editing ? null : (
            <p className="m-0 min-w-0 break-words text-base leading-base text-fg" data-rule-words="" id={words}>
              {shownWords(rule.words)}
            </p>
          )}
          {old === undefined || editing ? null : (
            <p className="m-0 min-w-0 break-words text-cell leading-base text-muted" data-rule-instead="">
              If you approve, this replaces {old.id}: {shownWords(old.words)}
            </p>
          )}
          <div className="flex min-w-0 flex-col gap-2">
            <p className="m-0 flex min-w-0 flex-wrap gap-x-4 text-cell leading-base text-muted" data-rule-about="">
              <span className="whitespace-nowrap">
                {rule.id} · {waits ? 'Waits for your yes' : whoWrote(rule)}
              </span>
              <time className="whitespace-nowrap" dateTime={rule.at} title={written.time}>
                {written.day}
              </time>
            </p>
            {editing || asking ? null : (
              <div className={`flex shrink-0 gap-1 ${waits ? '' : '-ml-[var(--pad-control-x)]'}`} data-rule-acts="">
                {waits ? (
                  <span className="inline-flex" data-press-of={rule.id} data-press-version={rule.words}>
                    <Button
                      aria-describedby={words}
                      className="min-h-[44px]"
                      disabled={busy}
                      onClick={() => void act({ action: 'approve', ids: [rule.id] })}
                      type="button"
                      variant="primary"
                    >
                      Approve
                    </Button>
                  </span>
                ) : null}
                <Button
                  aria-describedby={words}
                  className="min-h-[44px]"
                  disabled={busy}
                  onClick={() => turnTo({ id: rule.id, mode: 'edit', text: rule.words })}
                  type="button"
                  variant="ghost"
                >
                  Change
                </Button>
                <Button
                  aria-describedby={words}
                  className="min-h-[44px]"
                  disabled={busy}
                  onClick={() => turnTo({ id: rule.id, mode: 'confirm' })}
                  type="button"
                  variant="ghost"
                >
                  Remove
                </Button>
              </div>
            )}
          </div>
        </div>
        {editing && row.mode === 'edit' ? (
          <form
            className="flex min-w-0 flex-col gap-2"
            ref={showWhole}
            onSubmit={event => {
              event.preventDefault();
              const next = row.text.trim();
              if (next !== '' && next !== rule.words) void act({ action: 'replace', id: rule.id, words: next });
            }}
          >
            <Textarea
              aria-label={`New words for rule ${rule.id}`}
              className="max-h-[40dvh] min-h-[88px] w-full text-base [field-sizing:content]"
              disabled={busy}
              maxLength={RULE_WORDS_MAX}
              onChange={event => {
                // The box has grown with the words by now: Save stays on the screen.
                showWhole(event.target.form);
                setRow({ id: rule.id, mode: 'edit', text: event.target.value });
              }}
              ref={focusField}
              value={row.text}
            />
            <p className="m-0 text-cell leading-base text-muted">
              {String(row.text.length)} of {String(RULE_WORDS_MAX)}
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                busy={busy}
                className="min-h-[44px]"
                disabled={busy || row.text.trim() === '' || row.text.trim() === rule.words}
                type="submit"
                variant="primary"
              >
                Save
              </Button>
              <Button
                className="min-h-[44px]"
                disabled={busy}
                onClick={() => leave(rule.id)}
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : null}
        {asking ? (
          <div className="flex min-w-0 flex-col gap-2" data-rule-confirm="" ref={focusKeep}>
            <p className="m-0 min-w-0 text-cell leading-base">Remove this rule? The ferret is told at once.</p>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                busy={busy}
                className="min-h-[44px]"
                disabled={busy}
                onClick={() => void act({ action: 'drop', id: rule.id })}
                type="button"
                variant="destructive"
              >
                Yes, remove
              </Button>
              <Button
                className="min-h-[44px]"
                data-keep=""
                disabled={busy}
                onClick={() => leave(rule.id)}
                type="button"
                variant="outline"
              >
                Keep
              </Button>
            </div>
          </div>
        ) : null}
        {refusal?.id === rule.id ? (
          <p
            className="m-0 min-w-0 break-words text-cell font-medium leading-base text-err"
            data-rule-refused=""
            role="alert"
          >
            {refusal.text}
          </p>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-6 p-4 outline-none" data-ferret-rules={ferret} ref={box} tabIndex={-1}>
      {read.damaged === undefined ? null : (
        <div className="flex min-w-0 flex-col gap-1" data-rules-damaged="" role="alert">
          <p className="m-0 min-w-0 text-base font-semibold leading-base text-err">{DAMAGED}</p>
          <p className="m-0 min-w-0 break-words text-cell leading-base text-fg">{damagedHelp(ferret)}</p>
        </div>
      )}
      {read.unreadable === 0 ? null : (
        <p className="m-0 min-w-0 text-cell leading-base text-err" data-rules-unreadable="">
          {String(read.unreadable)} rules this app cannot read
        </p>
      )}
      {waiting.length + inForce.length > 0 || read.damaged !== undefined || read.unreadable > 0 ? null : (
        <p className="m-0 min-w-0 text-cell leading-base text-muted" data-rules-none="" role="status">
          No rules yet. Tell this ferret what holds from now on, and it writes it down here.
        </p>
      )}
      {refusal?.id === ALL ? (
        <p
          className="m-0 min-w-0 break-words text-cell font-medium leading-base text-err"
          data-rules-refused=""
          role="alert"
        >
          {refusal.text}
        </p>
      ) : null}
      {waiting.length === 0 ? null : (
        <section aria-label="New, waits for your yes" className="min-w-0" data-rules-waiting="">
          {/* Every button here stands at the left, so "Too soon" stands there too: in the middle of a wide page nobody sees it. */}
          <SurePresses className="flex flex-col gap-3 [&>[data-press-said]]:ml-0">
            <div className="flex min-w-0 flex-col gap-1">
              <h3 className="m-0 text-title font-semibold leading-tight text-fg">New, waits for your yes</h3>
              <p className="m-0 text-cell leading-base text-muted">
                The ferret wrote these down itself. You have not confirmed them.
              </p>
              {item === undefined ? null : (
                <p className="m-0 text-cell leading-base text-fg">The “Got it” button does not approve rules.</p>
              )}
            </div>
            {waiting.length === 1 ? null : (
              <span
                className="inline-flex self-start"
                data-press-of={`${ALL}-${String(acts)}`}
                data-press-version={waiting.map(rule => rule.id).join(' ')}
              >
                <Button
                  className="min-h-[44px]"
                  data-rules-approve-all=""
                  disabled={busy}
                  onClick={() => void act({ action: 'approve', ids: waiting.map(rule => rule.id) })}
                  type="button"
                  variant="outline"
                >
                  Approve all {String(waiting.length)}
                </Button>
              </span>
            )}
            <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">{waiting.map(card(true))}</ul>
          </SurePresses>
        </section>
      )}
      {inForce.length === 0 ? null : (
        <section aria-label="Already in force" className="flex min-w-0 flex-col gap-3" data-rules-in-force="">
          {item !== undefined && inForce.length > 3 ? (
            <details className="min-w-0" data-rules-fold="">
              <summary className="min-h-[44px] cursor-pointer text-title font-semibold leading-tight text-fg">
                {String(inForce.length)} already in force
              </summary>
              <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">{inForce.map(card(false))}</ul>
            </details>
          ) : (
            <>
              <h3 className="m-0 text-title font-semibold leading-tight text-fg">Already in force</h3>
              <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">{inForce.map(card(false))}</ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
