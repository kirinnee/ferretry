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
/** While a tool waits for the registry's first word, the section asks again this often. */
const RECHECK_MS = 3000;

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
  const [again, setAgain] = useState(0);
  const reader = useRef(read);
  reader.current = read;
  const cardPlaced = useSlotHasUsablePanels(daemon ?? '', MISSING_TOOL_SLOT);

  useEffect(() => {
    let live = true;
    void looks;
    void again;
    reader.current().then(
      value => live && setResult({ kind: 'ready', value }),
      // A failed look keeps the last list: the section never blanks because one read did not answer.
      () => live && setResult(before => (before.kind === 'ready' ? before : { kind: 'failed' })),
    );
    return () => {
      live = false;
    };
  }, [looks, again]);

  // "Check again" above: what the cards said is forgotten (a card looks again by itself), so a tool removed since shows as missing again.
  useEffect(() => {
    void looks;
    setCard({});
  }, [looks]);

  const rows = result.kind === 'ready' ? aiRowsOf(result.value, card, working) : [];
  const waiting = anyUnchecked(rows);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setAgain(count => count + 1), recheckMs);
    return () => clearInterval(timer);
  }, [waiting, recheckMs]);

  const said = useCallback((key: string, here: boolean | undefined, installed: boolean) => {
    setCard(before => (before[key] === here ? before : { ...before, [key]: here }));
    // Only a tool that is HERE (the card found it, or installed it) makes the registry be read again: a card that says "missing" says nothing new.
    if (installed || here === true) setAgain(count => count + 1);
  }, []);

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
  onSaid,
  onWorking,
}: {
  readonly row: AiRow;
  readonly daemon: string | undefined;
  readonly cardPlaced: boolean;
  readonly onSaid: (here: boolean | undefined, installed: boolean) => void;
  readonly onWorking: (working: boolean) => void;
}): ReactNode {
  const card = row.state !== 'here' && daemon !== undefined && cardPlaced;
  // Said once: with a card placed the card has its own words; without one, the registry's reason, or "Not on this computer".
  const line =
    row.state === 'here' ? row.version : row.state === 'missing' && !card ? (row.reason ?? NOT_HERE_WORDS) : undefined;
  return (
    <li className="flex min-w-0 flex-col gap-2 px-3 py-2.5" data-ai-tool={row.key} data-state={row.state}>
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-cell text-fg">{row.label}</p>
          {line === undefined ? null : <p className="m-0 text-meta text-muted">{line}</p>}
        </div>
        <Badge tone={TONE[row.state]} className="shrink-0">
          {WORDS[row.state]}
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
