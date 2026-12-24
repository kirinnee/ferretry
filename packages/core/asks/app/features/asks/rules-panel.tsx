/**
 * "RULES YOU GAVE", on a ferret's page beside its asks: the standing words the ferret kept from the owner (`fy agenda rule add`),
 * each with its time in Pacific, who wrote it down, a Change (one text field, 240 characters) and a Remove that asks once.
 * After each act the list is what the daemon answered; a refusal is drawn as the daemon wrote it.
 *
 * It draws NOTHING while there are no rules, while the daemon has no such route, and while the read is on its way: the chat is
 * the chat, with no empty box. A damaged rules file is the one thing drawn without a rule: the daemon's own sentence.
 *
 * A rule's words are DATA: they are drawn as text on one line in quotes, never as markup, never as a heading or a second rule.
 */
import { Button, Textarea } from '@ferretry/app/ui';
import { useCallback, useEffect, useId, useState } from 'react';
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

/** The `source` values the daemon sends for words it found in a message the owner really sent (davonte's `source`, not in the shape yet). */
const OWNER_SOURCES: ReadonlySet<string> = new Set(['owner', 'owner-message', 'owner-words']);

/** Who the words are from, in the one sentence a row carries. A ferret's own note is never drawn as the owner's word. */
export function whoWrote(rule: RuleRow): string {
  if (rule.writtenBy === 'owner') return 'Set by you';
  if (rule.source !== undefined && OWNER_SOURCES.has(rule.source)) return 'Your own words, kept by the ferret';
  return "The ferret's own note, not confirmed by you";
}

type Row = { readonly id: string } & (
  | { readonly mode: 'edit'; readonly text: string }
  | { readonly mode: 'confirm' }
);

export function RulesPanel({ client, ferret }: RulesPanelProps) {
  const [now, setNow] = useState<RulesNow | undefined>(undefined);
  /** The one row being changed or asked about; the others stay as they are. */
  const [row, setRow] = useState<Row | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** The daemon's sentence for the last refusal, shown with the row it concerns. */
  const [refusal, setRefusal] = useState<{ readonly id: string; readonly text: string } | undefined>(undefined);
  const headingId = useId();

  useEffect(() => {
    let live = true;
    void readRules(client, ferret).then(read => {
      if (live) setNow(read);
    });
    return () => {
      live = false;
    };
  }, [client, ferret]);

  const act = useCallback(
    async (change: RuleChange): Promise<void> => {
      setBusy(true);
      setRefusal(undefined);
      try {
        setNow(await changeRule(client, ferret, change));
        setRow(undefined);
      } catch (error) {
        setRefusal({ id: change.id, text: error instanceof Error ? error.message : String(error) });
      } finally {
        setBusy(false);
      }
    },
    [client, ferret],
  );

  if (now === undefined) return null;
  if (now.rules.length === 0 && now.damaged === undefined) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2 p-4"
      data-ferret-rules={ferret}
    >
      <h2 className="m-0 text-cell font-medium leading-base" id={headingId}>
        Rules you gave
      </h2>
      {now.damaged === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base" data-rules-damaged="" role="alert">
          {now.damaged}
        </p>
      )}
      {now.unreadable === 0 ? null : (
        <p className="m-0 min-w-0 text-cell leading-base text-muted">
          {String(now.unreadable)} rules this app cannot read
        </p>
      )}
      <ul className="m-0 flex min-w-0 list-none flex-col gap-3 p-0">
        {now.rules.map(rule => (
          <li className="flex min-w-0 flex-col gap-1" data-rule={rule.id} key={rule.id}>
            <p className="m-0 min-w-0 break-words leading-base">
              <span className="text-muted">{rule.id}</span> “{rule.words}”
            </p>
            <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">
              {pacificTime(rule.at)} · {whoWrote(rule)}
            </p>
            {row?.id === rule.id && row.mode === 'edit' ? (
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
            ) : row?.id === rule.id && row.mode === 'confirm' ? (
              <div className="flex min-w-0 flex-col gap-2" data-rule-confirm="">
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
                    disabled={busy}
                    onClick={() => {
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
            ) : (
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  className="min-h-[44px] min-w-0 flex-1"
                  disabled={busy}
                  onClick={() => {
                    setRefusal(undefined);
                    setRow({ id: rule.id, mode: 'edit', text: rule.words });
                  }}
                  type="button"
                  variant="outline"
                >
                  Change
                </Button>
                <Button
                  className="min-h-[44px] min-w-0 flex-1"
                  disabled={busy}
                  onClick={() => {
                    setRefusal(undefined);
                    setRow({ id: rule.id, mode: 'confirm' });
                  }}
                  type="button"
                  variant="outline"
                >
                  Remove
                </Button>
              </div>
            )}
            {refusal?.id === rule.id ? (
              <p className="m-0 min-w-0 break-words text-cell leading-base" data-rule-refused="" role="alert">
                {refusal.text}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
