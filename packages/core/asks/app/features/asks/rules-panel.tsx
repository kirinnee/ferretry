/**
 * "RULES YOU GAVE", on a ferret's page beside its asks: the standing words the ferret kept from the owner (`fy agenda rule add`),
 * each with its time in Pacific, who wrote it down, a Change (one text field, 2,000 characters) and a Remove that asks once.
 * Two lists, never one: the rules that are the owner's (their own words, or set by them here) and, apart, the ferret's own notes,
 * which are NOT confirmed by the owner and allow nothing. After each act the list is what the daemon answered; a refusal is drawn as the
 * owner's sentence when the page words that refusal (by its code, see `refusalText`), otherwise
 * as the daemon wrote it. The lists are read again whenever the ferret’s asks change.
 *
 * It is SHUT by default and takes NO line above the reply box: the way in is "Rules (3)" in the ferret's Options menu and in an open item's "…" menu
 * (`publishRulesEntry`), and it opens the lists in a sheet. What the owner must not miss stays in sight without a tap: a damaged rules file and rules
 * this app cannot read.
 *
 * It draws NOTHING while there are no rules, while the daemon has no such route, and while the read is on its way: the chat is
 * the chat, with no empty box. A damaged rules file is the one thing drawn without a rule: `damagedText`, what is wrong and what to do.
 *
 * A rule's words are DATA: they are drawn as text on one line in quotes, never as markup, never as a heading or a second rule,
 * and a quote mark inside them is drawn as a single quote so that it cannot look like the end of the quote.
 */
import { publishRulesEntry } from '@ferretry/app';
import { BottomSheet, Button, ContextMenu, Textarea } from '@ferretry/app/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RULE_TOO_LONG_CODE, type Rule } from '../../../contract/rules.ts';
import { AsksChangedV2 } from '../../../contract/v2/index.ts';
import {
  changeRule,
  readRules,
  RULE_WORDS_MAX,
  type RuleChange,
  type RuleRow,
  type RulesClient,
  type RulesNow,
} from './rules-api.ts';

export interface RulesPanelProps {
  readonly client: RulesClient;
  readonly ferret: string;
}

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** "Dec 24, 2:30 PM PST", always Pacific; a stamp that is not a date is shown as it came. */
export function pacificTime(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : PACIFIC.format(date);
}

/** The one `source` the daemon sends for words it found whole in a message the owner really sent: the contract's own value. */
const OWNER_SOURCE = 'owner-message' satisfies Rule['source'];

/** True for a rule that is the owner's: written by them here, or their own words that the ferret kept. Everything else is a ferret's note. */
export function isOwners(rule: RuleRow): boolean {
  return rule.writtenBy === 'owner' || rule.source === OWNER_SOURCE;
}

/** Who the words are from, in the short line a row carries. A ferret's own note is never drawn as the owner's word. */
export function whoWrote(rule: RuleRow): string {
  if (rule.writtenBy === 'owner') return 'Set by you';
  if (rule.source === OWNER_SOURCE) return 'In your words';
  return 'Written by the ferret';
}

/** Zero-width and direction-control characters: invisible, and a right-to-left override turns the rest of the row (the closing quote too) backwards. */
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** The rule's words inside the quotes of its row: invisible characters are left out, and any quote mark inside them is drawn as a single quote, so it cannot end the quote. */
export function quoted(words: string): string {
  return `“${words.replace(INVISIBLE, '').replace(/[“”"]/gu, "'")}”`;
}

/**
 * The sentence a refused change shows the OWNER. A ferret reads the daemon's own sentences; the owner reads these, chosen by the
 * refusal's CODE (`DaemonCallError.code`) and never by its words. A refusal with no sentence of its own here is drawn as the daemon wrote it.
 */
export function refusalText(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === RULE_TOO_LONG_CODE)
    return `Not saved. Write one plain line of at most ${String(RULE_WORDS_MAX)} characters.`;
  return error instanceof Error ? error.message : String(error);
}

/** What the owner reads when the rules file cannot be read: the file, and the two things that work (tried on a real state port: a change is refused, the file is left as it is). */
function damagedText(ferret: string): string {
  return `This ferret’s rules cannot be read, so none of them counts now. The file is state/asks/rules/${ferret}.json in the Ferretry home. Mend it, or move it away to start with no rules.`;
}

type Row = { readonly id: string } & ({ readonly mode: 'edit'; readonly text: string } | { readonly mode: 'confirm' });

/** Keep is the button that has the focus when a Remove asks, so a stray Enter keeps the rule. */
const focusKeep = (box: HTMLElement | null): void => {
  box?.querySelector<HTMLElement>('[data-keep]')?.focus();
};

/** The box that Change opens takes the focus, so a keyboard or a screen reader starts typing at once. */
const focusField = (box: HTMLTextAreaElement | null): void => {
  box?.focus();
};

/** Where the focus goes back to once the row it was in closes, or stays shut: the row's own button, its box, or its Keep. */
interface Back {
  readonly id: string;
  readonly to: 'row' | 'field' | 'keep';
}

export function RulesPanel({ client, ferret }: RulesPanelProps) {
  const [now, setNow] = useState<RulesNow | undefined>(undefined);
  /** The one row being changed or asked about; the others stay as they are. */
  const [row, setRow] = useState<Row | undefined>(undefined);
  // The rule whose "…" is open on a phone, and where: the app's own menu (it places itself in the room there is, closes on Escape and on a press beside it).
  const [menu, setMenu] = useState<
    { readonly id: string; readonly x: number; readonly y: number; readonly end: number } | undefined
  >(undefined);
  const trigger = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  /** The daemon's sentence for the last refusal, shown with the row it concerns. */
  const [refusal, setRefusal] = useState<{ readonly id: string; readonly text: string } | undefined>(undefined);
  /** Shut by default: the lists open with a tap, and stay open while a change is being made or refused. */
  const [open, setOpen] = useState(false);
  const listId = useId();
  const ownersId = useId();
  const notesId = useId();
  const box = useRef<HTMLDivElement>(null);
  /** The lists, in the sheet at the body: the rows' own buttons are looked for here. */
  const lists = useRef<HTMLDivElement>(null);
  /** Set by every act that closes or fails a row; the effect below moves the focus once the page has settled. */
  const back = useRef<Back | undefined>(undefined);

  // Read at first, and again whenever the ferret's asks change: a rule its ferret added or the owner answered shows up without a reload.
  useEffect(() => {
    let live = true;
    const read = (): void => {
      void readRules(client, ferret).then(next => {
        if (live) setNow(next);
      });
    };
    read();
    const stop = client.subscribe(AsksChangedV2, read);
    return () => {
      live = false;
      stop();
    };
  }, [client, ferret]);

  // A closed row, a refused save and a Keep must not drop the focus on the page body: the keyboard would start again from the top.
  useEffect(() => {
    const want = back.current;
    if (want === undefined || busy) return;
    const mine = [...(lists.current?.querySelectorAll<HTMLElement>('[data-rule]') ?? [])].find(
      each => each.getAttribute('data-rule') === want.id,
    );
    if (want.to === 'row' && row !== undefined) return;
    back.current = undefined;
    const target =
      want.to === 'field'
        ? mine?.querySelector<HTMLElement>('textarea')
        : want.to === 'keep'
          ? mine?.querySelector<HTMLElement>('[data-keep]')
          : // Back on the row: the Change beside the words, or on a phone (where the acts stand behind the "…") the "…" itself.
            mine?.querySelector<HTMLElement>(
              window.matchMedia?.('(min-width: 640px)').matches === false
                ? '[data-rule-more]'
                : '[data-rule-acts] > div button',
            );
    (target ?? box.current)?.focus();
  });

  const act = useCallback(
    async (change: RuleChange): Promise<void> => {
      setBusy(true);
      setRefusal(undefined);
      try {
        setNow(await changeRule(client, ferret, change));
        back.current = { id: change.id, to: 'row' };
        setRow(undefined);
      } catch (error) {
        back.current = { id: change.id, to: change.action === 'replace' ? 'field' : 'keep' };
        setRefusal({ id: change.id, text: refusalText(error) });
      } finally {
        setBusy(false);
      }
    },
    [client, ferret],
  );

  const total = now?.rules.length ?? 0;
  // The way into the lists, for the menus that offer "Rules (N)".
  // biome-ignore lint/correctness/useExhaustiveDependencies: `total` is the whole of what the entry says
  useEffect(
    () => (total === 0 ? undefined : publishRulesEntry(ferret, { count: total, open: () => setOpen(true) })),
    [ferret, total],
  );
  // No rules, no sheet: the last rule gone shuts it, so the next rule (hours later) does not open it over the page unasked.
  useEffect(() => {
    if (total === 0) {
      setOpen(false);
      setRow(undefined);
      setRefusal(undefined);
      setMenu(undefined);
    }
  }, [total]);
  if (now === undefined) return null;
  if (now.rules.length === 0 && now.damaged === undefined) return null;
  const owners = now.rules.filter(isOwners);
  const notes = now.rules.filter(rule => !isOwners(rule));

  const change = (rule: RuleRow): void => {
    setRefusal(undefined);
    setMenu(undefined);
    setRow({ id: rule.id, mode: 'edit', text: rule.words });
  };
  const remove = (rule: RuleRow): void => {
    setRefusal(undefined);
    setMenu(undefined);
    setRow({ id: rule.id, mode: 'confirm' });
  };
  const menuRule = menu === undefined ? undefined : now.rules.find(each => each.id === menu.id);

  const item = (rule: RuleRow) => {
    const editing = row?.id === rule.id && row.mode === 'edit';
    const asking = row?.id === rule.id && row.mode === 'confirm';
    return (
      <li
        className="flex min-w-0 flex-col gap-3 border-0 border-t border-solid border-border-soft pt-5 first:border-t-0 first:pt-0"
        data-rule={rule.id}
        key={rule.id}
      >
        <div className="flex min-w-0 flex-row items-start justify-between gap-2 sm:gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {editing ? null : (
              <p className="m-0 min-w-0 break-words leading-base">
                <span className="text-muted">{rule.id}</span> {quoted(rule.words)}
              </p>
            )}
            <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">
              {editing ? `${rule.id} · ` : ''}
              {pacificTime(rule.at)} · {whoWrote(rule)}
            </p>
          </div>
          {editing || asking ? null : (
            // On a phone the two acts stand behind ONE "…" (a 44 px finger) so the words keep the width: the app's menu names the rule in each entry. From the small width up they stand beside the rule as before.
            <div className="-mr-3 flex shrink-0 items-start" data-rule-acts="">
              <span className="sm:hidden">
                <Button
                  aria-expanded={menu?.id === rule.id}
                  aria-haspopup="menu"
                  aria-label={`Change or remove ${rule.id}`}
                  className="min-h-[44px] min-w-[44px] px-0"
                  data-rule-more=""
                  disabled={busy}
                  onClick={event => {
                    const box = event.currentTarget.getBoundingClientRect();
                    trigger.current = event.currentTarget;
                    setMenu(
                      menu?.id === rule.id
                        ? undefined
                        : { id: rule.id, x: box.left, y: box.bottom + 4, end: box.right },
                    );
                  }}
                  type="button"
                  variant="ghost"
                >
                  <svg aria-hidden="true" fill="currentColor" height="18" viewBox="0 0 18 18" width="18">
                    <circle cx="3" cy="9" r="1.6" />
                    <circle cx="9" cy="9" r="1.6" />
                    <circle cx="15" cy="9" r="1.6" />
                  </svg>
                </Button>
              </span>
              <div className="hidden sm:flex">
                <Button
                  className="min-h-[44px] min-w-[44px] px-3"
                  disabled={busy}
                  onClick={() => change(rule)}
                  type="button"
                  variant="ghost"
                >
                  Change
                </Button>
                <Button
                  className="min-h-[44px] min-w-[44px] px-3"
                  disabled={busy}
                  onClick={() => remove(rule)}
                  type="button"
                  variant="ghost"
                >
                  Remove
                </Button>
              </div>
            </div>
          )}
        </div>
        {editing && row.mode === 'edit' ? (
          <form
            className="flex min-w-0 flex-col gap-2"
            onSubmit={event => {
              event.preventDefault();
              const words = row.text.trim();
              if (words !== '' && words !== rule.words) void act({ action: 'replace', id: rule.id, words });
            }}
          >
            <Textarea
              aria-label={`New words for rule ${rule.id}`}
              className="min-h-[88px] w-full"
              disabled={busy}
              maxLength={RULE_WORDS_MAX}
              onChange={event => setRow({ id: rule.id, mode: 'edit', text: event.target.value })}
              ref={focusField}
              value={row.text}
            />
            <p className="m-0 text-cell leading-base text-muted">
              {String(row.text.length)} of {String(RULE_WORDS_MAX)}
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                busy={busy}
                className="min-h-[44px] min-w-0 flex-1"
                disabled={busy || row.text.trim() === '' || row.text.trim() === rule.words}
                type="submit"
                variant="primary"
              >
                Save
              </Button>
              <Button
                className="min-h-[44px] min-w-0 flex-1"
                disabled={busy}
                onClick={() => {
                  back.current = { id: rule.id, to: 'row' };
                  setRow(undefined);
                  setRefusal(undefined);
                }}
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
                className="min-h-[44px] min-w-0 flex-1"
                disabled={busy}
                onClick={() => void act({ action: 'drop', id: rule.id })}
                type="button"
                variant="destructive"
              >
                Yes, remove
              </Button>
              <Button
                className="min-h-[44px] min-w-0 flex-1"
                data-keep=""
                disabled={busy}
                onClick={() => {
                  back.current = { id: rule.id, to: 'row' };
                  setRow(undefined);
                  setRefusal(undefined);
                }}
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

  const expanded = open;

  return (
    <div
      // Nothing to say above the message box (the lists are in the sheet): the box takes no room.
      className={
        now.damaged === undefined && now.unreadable === 0
          ? 'contents'
          : 'flex min-w-0 flex-col gap-2 px-4 py-1 outline-none'
      }
      data-ferret-rules={ferret}
      ref={box}
      tabIndex={-1}
    >
      {now.damaged === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-err" data-rules-damaged="" role="alert">
          {damagedText(ferret)}
        </p>
      )}
      {now.unreadable === 0 ? null : (
        <p className="m-0 min-w-0 text-cell leading-base text-muted">
          {String(now.unreadable)} rules this app cannot read
        </p>
      )}
      {/* At the page's body: this panel stands in the chat's foot, which is out of sight while an item's own box is there. */}
      {typeof document === 'undefined'
        ? null
        : createPortal(
            <BottomSheet
              ariaLabel="Rules you gave"
              closeLabel="Close the rules"
              id={listId}
              onClose={() => {
                // A rule being CHANGED holds the sheet: a tap beside it does not lose the words (its own Cancel and Save end it). Only while there is
                // something to lose: a rule taken away meanwhile (on another device) leaves nothing to hold, and "Remove?" closes with a tap beside it.
                if (row?.mode === 'edit' && now.rules.some(rule => rule.id === row.id)) return;
                setOpen(false);
                setRow(undefined);
                setRefusal(undefined);
              }}
              open={expanded}
              panelClassName="bg-surface"
              // Over an open item's sheet (a phone's is at 60) and the drawer's scrim.
              zIndexClass="z-[70]"
            >
              <div
                className="flex min-w-0 flex-col gap-6 overflow-y-auto px-4 pb-4 pt-2"
                data-rules-list=""
                ref={lists}
              >
                {owners.length === 0 ? null : (
                  <section aria-labelledby={ownersId} className="flex min-w-0 flex-col gap-4" data-rules-owners="">
                    <h2 className="m-0 text-title font-semibold leading-tight text-fg" id={ownersId}>
                      Rules you gave
                    </h2>
                    <ul className="m-0 flex min-w-0 list-none flex-col gap-5 p-0">{owners.map(item)}</ul>
                  </section>
                )}
                {notes.length === 0 ? null : (
                  <section aria-labelledby={notesId} className="flex min-w-0 flex-col gap-4" data-rules-notes="">
                    <div className="flex min-w-0 flex-col gap-1">
                      <h2 className="m-0 text-title font-semibold leading-tight text-fg" id={notesId}>
                        The ferret’s own notes
                      </h2>
                      <p className="m-0 text-cell leading-base text-muted">Not confirmed by you. They allow nothing.</p>
                    </div>
                    <ul className="m-0 flex min-w-0 list-none flex-col gap-5 p-0">{notes.map(item)}</ul>
                  </section>
                )}
              </div>
            </BottomSheet>,
            document.body,
          )}
      {/* At the body too: this panel stands in the chat's foot, which is inert while an item's own box is there. */}
      {typeof document === 'undefined'
        ? null
        : createPortal(
            <ContextMenu
              anchor={menu === undefined ? { x: 0, y: 0 } : { x: menu.x, y: menu.y, end: menu.end }}
              ariaLabel="What to do with this rule"
              items={
                menuRule === undefined
                  ? []
                  : [
                      { key: 'change', label: `Change ${menuRule.id}`, onSelect: () => change(menuRule) },
                      { key: 'remove', label: `Remove ${menuRule.id}`, onSelect: () => remove(menuRule) },
                    ]
              }
              onClose={() => setMenu(undefined)}
              open={menu !== undefined && menuRule !== undefined}
              touch
              triggerRef={trigger}
            />,
            document.body,
          )}
    </div>
  );
}
