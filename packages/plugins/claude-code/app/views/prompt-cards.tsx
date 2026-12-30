/**
 * The two answer cards. Each shows what the pane showed (the harness's own words, one button per row in the harness's
 * order, the cursor row marked), answers through the daemon, and says out loud the four outcomes:
 *   GONE: the pane no longer shows it; nothing was typed.   NOT CLEARED: the key landed and the same prompt is still
 *   up, never re-sent by itself.   REFUSED: the daemon's sentence.   ANSWERED: the card waits for the ferret to move on.
 * A row that TRUSTS something is never the primary action, even when the harness's cursor sits on it.
 */

import { useId, useRef, useState } from 'react';
import { announcePanelReveal, daemonOfClient, noteRequestPress, useWholeSeen } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import './prompt-cards.css';
import type { HarnessDialog, PermissionRequest } from '../../contract/index.ts';
import type { ClaudeCodeClient } from '../lib/client.ts';
import {
  HarnessDialogGone,
  answerHarnessDialog,
  harnessDialogSentence,
  harnessTrustNote,
} from '../lib/harness-dialogs.ts';
import {
  PermissionPromptGone,
  answerPermissionRequest,
  DENY_ONLY_QUESTION,
  hasNoAllowRow,
  DENY_ONLY_SENTENCE,
  commandUnreadable,
  noteBlocks,
  offeredOptions,
  permissionWords,
  requestOptionWords,
  severalLinesReason,
} from '../lib/permission-requests.ts';

type Phase = 'idle' | 'sending' | 'answered' | 'gone' | 'stuck' | { readonly refused: string };

const phaseText = (phase: Phase, agent: string, what: 'prompt' | 'dialog'): string | null => {
  if (phase === 'idle') return null;
  if (phase === 'sending') return 'Sending…';
  if (phase === 'answered') return `Answered, waiting for ${agent} to continue.`;
  if (phase === 'gone') return `This ${what} is gone: it changed on the ferret’s screen. Nothing was sent.`;
  if (phase === 'stuck')
    return `The answer was typed, but the same ${what} is still on the ferret’s screen. Check the Console before answering again.`;
  return phase.refused;
};

function useAnswer(
  gone: (error: unknown) => boolean,
  onSettled: (() => void) | undefined,
): {
  phase: Phase;
  active: number | 'escape' | null;
  run: (choice: number | 'escape', go: () => Promise<{ readonly cleared: boolean }>) => Promise<void>;
} {
  const [phase, setPhase] = useState<Phase>('idle');
  const [active, setActive] = useState<number | 'escape' | null>(null);
  const lock = useRef(false);
  const run = async (choice: number | 'escape', go: () => Promise<{ readonly cleared: boolean }>): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setActive(choice);
    setPhase('sending');
    try {
      const result = await go();
      setPhase(result.cleared ? 'answered' : 'stuck');
      if (result.cleared) onSettled?.();
    } catch (cause) {
      if (gone(cause)) {
        setPhase('gone');
        onSettled?.();
      } else setPhase({ refused: cause instanceof Error ? cause.message : 'The answer could not be sent.' });
    } finally {
      lock.current = false;
      setActive(null);
    }
  };
  return { phase, active, run };
}

export interface CardProps {
  readonly client: ClaudeCodeClient;
  readonly ferret: string;
  readonly agentName: string;
  readonly onSettled?: () => void;
}

/**
 * A call's note, line breaks kept. The server's words stand in a block of their own, visibly apart and labelled, and Claude's own
 * lines stand outside it: a row a server wrote as "Claude Code says: …" is a row INSIDE its block, never Claude's line.
 */
function PermissionNote({ note }: { readonly note: string }) {
  const blocks = noteBlocks(note);
  const [only] = blocks;
  if (only?.kind === 'plain' && blocks.length === 1) return <p data-permission-note="">{note}</p>;
  return (
    <div data-permission-note="">
      {blocks.map(block =>
        block.kind === 'server' ? (
          <figure className="fy-prompt-card__server" data-permission-server-says="" key={`server: ${block.rows}`}>
            <figcaption>The server says</figcaption>
            <pre>{block.rows}</pre>
          </figure>
        ) : block.kind === 'claude' ? (
          <p data-permission-claude-says="" key={`claude: ${block.text}`}>
            <strong>Claude Code says:</strong> {block.text}
          </p>
        ) : (
          <p key={`plain: ${block.text}`}>{block.text}</p>
        ),
      )}
    </div>
  );
}

export function PermissionCard({
  client,
  ferret,
  agentName,
  request,
  onSettled,
}: CardProps & { readonly request: PermissionRequest }) {
  const headingId = useId();
  const { phase, active, run } = useAnswer(cause => cause instanceof PermissionPromptGone, onSettled);
  const busy = phase === 'sending' || phase === 'answered' || phase === 'gone';
  const words = permissionWords(agentName, request);
  const text = phaseText(phase, agentName, 'prompt');
  // A request with no allow row at all was made so by its RUNNER (an ACP ferret: no terminal): the card says the runner's own sentence
  // and has no terminal to send a person to.
  const noAllowRow = hasNoAllowRow(request);
  const denyOnly = commandUnreadable(request) || noAllowRow;
  const daemon = daemonOfClient(client);
  // A YES STANDS ONLY AFTER SIGHT: what lets something through waits until this text's first line and its end each stood in sight here. Until
  // then "See the request" stands in its place; the No and the way to the terminal let nothing through and always stand.
  const box = useRef<HTMLElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const offered = offeredOptions(request);
  const lets = offered.some(option => option.kind !== 'deny');
  const version = JSON.stringify([
    request.id,
    words,
    offered.map(option => [option.number, option.label, option.kind]),
  ]);
  const { start, end, seen, counting, look } = useWholeSeen({
    box,
    answers: row,
    version,
    wanted: lets,
    place: 'text',
  });
  const yesStands = seen || counting;
  return (
    <section
      aria-labelledby={headingId}
      className="fy-prompt-card relative"
      data-permission-request={request.id}
      data-permission-phase={typeof phase === 'string' ? phase : 'refused'}
      ref={box}
    >
      {/* The marks take no room of their own: the card's grid would put 8 px beside each. */}
      <span aria-hidden="true" className="absolute inset-x-0 top-0 block h-px" data-permission-first="" ref={start} />
      <p id={headingId}>
        {words.lead}
        {words.what === undefined ? null : (
          <>
            {' '}
            {/* Drawn exactly as it runs, line breaks and spaces kept: joined, a second line reads as part of a comment on the first. */}
            <code data-lines={words.what.includes('\n') ? 'many' : 'one'}>{words.what}</code>
          </>
        )}
      </p>
      {words.says === undefined ? null : <p data-permission-says="">The agent says: {words.says}</p>}
      {words.note === undefined ? null : <PermissionNote note={words.note} />}
      {words.reason === undefined ? null : <p data-permission-reason="">{words.reason}</p>}
      {words.raw === undefined ? null : <pre data-permission-raw="">{words.raw}</pre>}
      {denyOnly && !severalLinesReason(request) ? (
        <p data-permission-deny-only="">
          {noAllowRow ? request.question : request.action === 'other' ? DENY_ONLY_QUESTION : DENY_ONLY_SENTENCE}
        </p>
      ) : null}
      <div className="fy-prompt-card__options relative" data-press-of={request.id} ref={row}>
        <span aria-hidden="true" className="absolute inset-x-0 top-0 block h-px" data-permission-end="" ref={end} />
        {lets && !yesStands ? (
          <Button
            className="!inline-block !h-auto max-w-full !whitespace-normal"
            data-press-at-once=""
            data-request-look=""
            onClick={() => {
              noteRequestPress();
              look();
            }}
            type="button"
            variant="primary"
          >
            See the request
          </Button>
        ) : null}
        {offered.map(option => {
          // What lets something through is drawn once the text was seen, and counts only when it was.
          if (option.kind !== 'deny' && !yesStands) return null;
          const label = requestOptionWords(request, option);
          return (
            <Button
              className="!inline-block !h-auto max-w-full !whitespace-normal [&>span]:mr-2"
              data-kind={option.kind}
              data-permission-option={option.number}
              data-press-at-once={option.kind === 'deny' ? '' : undefined}
              disabled={busy || (option.kind !== 'deny' && !seen)}
              busy={phase === 'sending' && active === option.number}
              key={option.number}
              onClick={() =>
                void run(option.number, () =>
                  answerPermissionRequest(client, ferret, {
                    kind: 'choice',
                    requestId: request.id,
                    number: option.number,
                  }),
                )
              }
              title={label.harness}
              type="button"
            >
              {label.label}
              {label.secondary === undefined ? null : <small> {label.secondary}</small>}
            </Button>
          );
        })}
        {denyOnly && !noAllowRow && daemon !== undefined ? (
          <Button
            className="!inline-block !h-auto max-w-full !whitespace-normal"
            data-permission-open-terminal=""
            data-press-at-once=""
            onClick={() => announcePanelReveal({ daemon, ferret, panel: 'terminals.console' })}
            type="button"
          >
            Open the terminal to answer
          </Button>
        ) : null}
      </div>
      {text === null ? null : <p role="status">{text}</p>}
    </section>
  );
}

export function DialogCard({
  client,
  ferret,
  agentName,
  dialog,
  onSettled,
}: CardProps & { readonly dialog: HarnessDialog }) {
  const headingId = useId();
  const { phase, active, run } = useAnswer(cause => cause instanceof HarnessDialogGone, onSettled);
  const busy = phase === 'sending' || phase === 'answered' || phase === 'gone';
  const text = phaseText(phase, agentName, 'dialog');
  return (
    <section
      aria-labelledby={headingId}
      className="fy-prompt-card"
      data-harness-dialog={dialog.id}
      data-dialog-kind={dialog.kind}
    >
      <p id={headingId}>{harnessDialogSentence(agentName, dialog)}</p>
      {dialog.body === undefined ? null : <p>{dialog.body}</p>}
      <div className="fy-prompt-card__options" data-press-of={dialog.id}>
        {dialog.options.map(option => (
          <Button
            className="!inline-block !h-auto max-w-full !whitespace-normal [&>span]:mr-2"
            data-dialog-option={option.number}
            data-trust={option.grantsTrust ? 'true' : undefined}
            disabled={busy}
            busy={phase === 'sending' && active === option.number}
            key={option.number}
            onClick={() =>
              void run(option.number, () =>
                answerHarnessDialog(client, ferret, { kind: 'choice', dialogId: dialog.id, number: option.number }),
              )
            }
            title={option.label}
            type="button"
          >
            {option.label}
            {dialog.options.length > 1 && option.number === dialog.selected ? ' · default' : ''}
            {option.grantsTrust ? <small> {harnessTrustNote(dialog)}</small> : null}
          </Button>
        ))}
        {dialog.escape === undefined ? null : (
          <Button
            className="!inline-block !h-auto max-w-full !whitespace-normal [&>span]:mr-2"
            data-dialog-escape=""
            data-press-at-once=""
            disabled={busy}
            busy={phase === 'sending' && active === 'escape'}
            onClick={() =>
              void run('escape', () => answerHarnessDialog(client, ferret, { kind: 'escape', dialogId: dialog.id }))
            }
            title="Esc"
            type="button"
          >
            {dialog.escape.charAt(0).toUpperCase()}
            {dialog.escape.slice(1)}
          </Button>
        )}
      </div>
      {text === null ? null : <p role="status">{text}</p>}
    </section>
  );
}
