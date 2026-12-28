/**
 * "AI tools", the second list of Settings › Computer tools (never the first-run page: setup asks which AI tools on its own page).
 *
 * One row per AI tool the registry lists (`ai-tools-model.ts`): the name and, by the badge, whether it is here. A tool that is not here
 * draws the ONE install card every page uses (Logins' `logins.missing-tool` slot, filled by Runtimes): its words, button, progress and
 * "Show what runs" are the card's, built again nowhere. With no card placed (Runtimes or Logins off) a missing tool says so and has no
 * button. The AI tools need no password of this page: the password field of the computer's tools above is not part of this list.
 */
import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { Badge, type BadgeTone } from '@ferretry/app/ui';
import { MISSING_TOOL_SLOT } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { Harness } from '../agents/agents-model.ts';
import { type AiRow, type AiState, aiRowsOf, anyUnchecked, type CardSays } from './ai-tools-model.ts';

const AI_TOOLS_HEADING = 'AI tools';
const WORDS: Readonly<Record<AiState, string>> = {
  here: 'Installed',
  missing: 'Not installed',
  unchecked: 'Checking…',
  installing: 'Installing…',
};
const TONE: Readonly<Record<AiState, BadgeTone>> = {
  here: 'ok',
  missing: 'pend',
  unchecked: 'pend',
  installing: 'accent',
};
/** What a missing tool says when no install card is placed. */
export const NOT_HERE_WORDS = 'Not on this computer';
/** What the section says when the registry could not be read and no list was ever seen. */
export const AI_TOOLS_UNREADABLE = 'The AI tools could not be read. Press Check again.';
/** While a tool waits for the registry's first word, the section asks again this often (the first pause; the later ones grow). */
const RECHECK_MS = 3000;
/** The pauses between the tries, times the first one: 3, 6, 12, 24, then 60 s. */
const PAUSES = [1, 2, 4, 8, 20] as const;
/** After this many reads in a row that left a tool unchecked, the section stops asking until "Check again". */
const MAX_TRIES = 10;
export const NOT_CHECKED_LINE = 'It could not be checked. Press Check again.';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly value: readonly Harness[] };

export function AiToolsSection({
  daemon,
  read,
  looks = 0,
  recheckMs = RECHECK_MS,
}: {
  readonly daemon: string | undefined;
  /** The registry's harnesses with their install facts (read quietly). */
  readonly read: () => Promise<readonly Harness[]>;
  /** Changes when "Check again" above was pressed: the registry is read again. */
  readonly looks?: number;
  readonly recheckMs?: number;
}): ReactNode {
  const [result, setResult] = useState<Read>({ kind: 'reading' });
  const [card, setCard] = useState<CardSays>({});
  /** Which cards have an install running (each card says so): the row's badge says "Installing…" while it does. */
  const [working, setWorking] = useState<Readonly<Record<string, boolean>>>({});
  const [round, setRound] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const reader = useRef(read);
  reader.current = read;
  const cardPlaced = useSlotHasUsablePanels(daemon ?? '', MISSING_TOOL_SLOT);

  // ONE read at a time. A reason to read again while one runs never starts a second: it is remembered (`follow`), and one more read
  // follows the answer. The answer of the running read is kept, unless an install ended after it was sent (`discard`): that answer is older.
  const flight = useRef({ busy: false, follow: false, discard: false, tries: 0, mounted: false });
  const readNow = useCallback(() => {
    const f = flight.current;
    if (f.busy) {
      f.follow = true;
      return;
    }
    f.busy = true;
    f.tries += 1;
    f.discard = false;
    const finish = (apply: () => void) => {
      f.busy = false;
      if (!f.mounted) return;
      const stale = f.discard;
      f.discard = false;
      if (!stale) apply();
      setRound(count => count + 1);
      if (f.follow || stale) {
        f.follow = false;
        readNow();
      }
    };
    reader.current().then(
      value => finish(() => setResult({ kind: 'ready', value })),
      // A failed look keeps the last list: the section never blanks because one read did not answer.
      () => finish(() => setResult(before => (before.kind === 'ready' ? before : { kind: 'failed' }))),
    );
  }, []);
  useEffect(() => {
    const f = flight.current;
    f.mounted = true;
    return () => {
      f.mounted = false;
    };
  }, []);

  // At the start and at "Check again" above: the tries begin anew.
  useEffect(() => {
    void looks;
    flight.current.tries = 0;
    setGaveUp(false);
    readNow();
  }, [looks, readNow]);

  // "Check again" above: what the cards said is forgotten (a card looks again by itself), so a tool removed since shows as missing again.
  useEffect(() => {
    void looks;
    setCard({});
  }, [looks]);

  const rows = result.kind === 'ready' ? aiRowsOf(result.value, card, working) : [];
  const waiting = anyUnchecked(rows);
  // The next read comes after the answer (or the failure) of the one before, never on a clock that runs on: 3, 6, 12, 24, then 60 s, about ten tries.
  useEffect(() => {
    void round;
    const f = flight.current;
    if (!waiting || f.busy || f.follow) return;
    if (f.tries >= MAX_TRIES) {
      setGaveUp(true);
      return;
    }
    const timer = setTimeout(
      readNow,
      recheckMs * (PAUSES[Math.max(0, Math.min(f.tries - 1, PAUSES.length - 1))] ?? 20),
    );
    return () => clearTimeout(timer);
  }, [round, waiting, recheckMs, readNow]);

  const said = useCallback(
    (key: string, here: boolean | undefined, installed: boolean) => {
      setCard(before => (before[key] === here ? before : { ...before, [key]: here }));
      // Only a tool that is HERE (the card found it, or installed it) makes the registry be read again: a card that says "missing" says nothing new.
      if (!installed && here !== true) return;
      const f = flight.current;
      f.tries = 0;
      setGaveUp(false);
      // A read that was sent before an install ended is older than that install: its answer is thrown away, and one more read follows.
      if (installed && f.busy) f.discard = true;
      readNow();
    },
    [readNow],
  );

  if (result.kind === 'failed')
    return (
      <section className="flex min-w-0 flex-col gap-2" data-onboarding-ai-tools="" data-ai-tools-unreadable="">
        <h2 className="m-0 text-row font-semibold text-fg">{AI_TOOLS_HEADING}</h2>
        <p className="m-0 text-cell text-muted">{AI_TOOLS_UNREADABLE}</p>
      </section>
    );
  if (rows.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2" data-onboarding-ai-tools="" aria-label={AI_TOOLS_HEADING}>
      <h2 className="m-0 text-row font-semibold text-fg">{AI_TOOLS_HEADING}</h2>
      <ul
        className="m-0 flex min-w-0 list-none flex-col divide-y divide-border rounded-lg border border-border p-0"
        data-ai-tools-rows=""
      >
        {rows.map(row => (
          <AiToolRow
            key={row.key}
            row={row}
            daemon={daemon}
            cardPlaced={cardPlaced}
            gaveUp={gaveUp}
            onSaid={(here, installed) => said(row.key, here, installed)}
            onWorking={on => setWorking(before => (before[row.key] === on ? before : { ...before, [row.key]: on }))}
          />
        ))}
      </ul>
    </section>
  );
}

function AiToolRow({
  row,
  daemon,
  cardPlaced,
  gaveUp,
  onSaid,
  onWorking,
}: {
  readonly row: AiRow;
  readonly daemon: string | undefined;
  readonly cardPlaced: boolean;
  /** The section has stopped asking: a tool still unchecked says so instead of "Checking…". */
  readonly gaveUp: boolean;
  readonly onSaid: (here: boolean | undefined, installed: boolean) => void;
  readonly onWorking: (working: boolean) => void;
}): ReactNode {
  const card = row.state !== 'here' && daemon !== undefined && cardPlaced;
  // Said once: with a card placed the card has its own words; without one, the registry's reason, or "Not on this computer".
  const stopped = row.state === 'unchecked' && gaveUp;
  const line =
    row.state === 'here'
      ? row.version
      : row.state === 'missing' && !card
        ? (row.reason ?? NOT_HERE_WORDS)
        : stopped
          ? NOT_CHECKED_LINE
          : undefined;
  return (
    <li className="flex min-w-0 flex-col gap-2 px-3 py-2.5" data-ai-tool={row.key} data-state={row.state}>
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-cell text-fg">{row.label}</p>
          {line === undefined ? null : <p className="m-0 text-meta text-muted">{line}</p>}
        </div>
        <Badge tone={TONE[row.state]} className="shrink-0">
          {stopped ? 'Not checked' : WORDS[row.state]}
        </Badge>
      </div>
      {card ? (
        <div className="min-w-0" data-ai-tool-install={row.key}>
          <PanelSlot
            daemon={daemon}
            slot={MISSING_TOOL_SLOT}
            props={{
              harness: row.key,
              label: row.label,
              quiet: true,
              bare: true,
              onWorking,
              onInstalled: () => onSaid(true, true),
              onChecked: (here: boolean | undefined) => onSaid(here, false),
            }}
          />
        </div>
      ) : null}
    </li>
  );
}
