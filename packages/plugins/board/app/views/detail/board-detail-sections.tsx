/**
 * THE SECTIONS OF A TASK'S DETAIL: plain headed blocks in one flowing page, each drawing one fact and deciding nothing.
 * Every text a ferret wrote (summary, premise, context, brief, How to test) is Markdown drawn by the chat's one
 * renderer (`taskProse`), so references and code read the same everywhere on a task.
 */

import { plainWords } from '@ferretry/std';
import { type TaskView, formatTaskRef, onMergeWords } from '../../../contract/index.ts';
import { taskNumberFacts } from '../../lib/number-facts.ts';
import { prHistory } from '../../../contract/pr-selection.ts';
import { type ProseTerm, type WhoseWords, WorkProse } from '@ferretry/app';
import { ItemNumber, Loading, TextLink } from '@ferretry/app/ui';
import { ExternalLink, GitBranch } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import {
  askOrigin,
  askWords,
  historyRows,
  isWebLink,
  linkLabel,
  prLine,
  prSetLine,
  prsInMergeOrder,
  testSteps,
} from '../../lib/board-detail.ts';
import type { RunningOnMachine } from '../../lib/board-model.ts';
import { askHeading, type TaskAsks } from '../../lib/board-asks.ts';
import { ageLabel, type FerretNames } from '../../lib/board-present.ts';
import { taskProse, type ProseRenderer } from '../prose.tsx';
import { BoardIcon } from '../board-icons.tsx';

export interface DetailSectionProps {
  readonly id: string;
  readonly title: ReactNode;
  readonly count?: number;
  readonly children: ReactNode;
}

/** A plain block: a small muted heading and the facts under it. Nothing folds and nothing is boxed. */
export function DetailSection({ id, title, count, children }: DetailSectionProps) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="fy-board-detail__section" data-section={id}>
      <h3 className="fy-board-detail__heading" id={heading}>
        {title}
        {count === undefined ? null : <span className="fy-board-detail__count">{count}</span>}
      </h3>
      <div className="fy-board-detail__body">{children}</div>
    </section>
  );
}

/** A person as a small round initial in the page's own colours; the name is always written beside it. */
export function Avatar({ name }: { readonly name: string }) {
  return (
    <span aria-hidden="true" className="fy-board-avatar">
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

/** A task text. Given a `docKey` (the brief, the spec) its box keeps the height it had when this device last drew it. */
export function Prose({
  text,
  docKey,
  terms,
  by,
}: {
  readonly text: string;
  /** Whose words they are. */
  readonly by: WhoseWords;
  readonly docKey?: string;
  /** The task's glossary, for the text as it is now. */
  readonly terms?: readonly ProseTerm[];
}) {
  return (
    <div className="fy-board-detail__prose">
      {docKey === undefined ? (
        taskProse(text, by)
      ) : (
        <WorkProse by={by} className="fy-seg" docKey={docKey} text={text} {...(terms === undefined ? {} : { terms })} />
      )}
    </div>
  );
}

/**
 * HOW TO TEST: the owner's checklist before the answer. A list is drawn as numbered steps (each keeps the number it
 * was written with), each with a box the owner ticks as they read (on this screen only: a tick is a reminder, never a
 * verdict, and no button sits under the steps: the owner answers in the agenda); a heading or label between steps is drawn as a sub-heading above the steps it introduces; anything
 * else is drawn whole.
 */
export function HowToTest({ text, renderProse }: { readonly text: string; readonly renderProse: ProseRenderer }) {
  const parsed = testSteps(text);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  if (parsed === null) return <div className="fy-board-test">{renderProse(text, 'ferret')}</div>;
  const toggle = (step: number): void =>
    setTicked(current => {
      const next = new Set(current);
      if (!next.delete(step)) next.add(step);
      return next;
    });
  const { blocks } = parsed;
  const total = blocks.reduce((count, block) => count + (block.kind === 'steps' ? block.steps.length : 0), 0);
  let place = 0;
  return (
    <div className="fy-board-test" data-test-steps={total}>
      {parsed.lead === null ? null : <div className="fy-board-test__lead">{renderProse(parsed.lead, 'ferret')}</div>}
      {blocks.map((block, at) => {
        if (block.kind === 'section')
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a block's place is its identity
            <div className="fy-board-test__section" data-test-section="" key={at}>
              {renderProse(block.text, 'ferret')}
            </div>
          );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a block's place is its identity
          <ol className="fy-board-test__list" key={at}>
            {block.steps.map(step => {
              const index = place++;
              return (
                <li className="fy-board-test__step" data-done={ticked.has(index) ? '' : undefined} key={index}>
                  <label className="fy-board-test__tick">
                    <input
                      aria-label={`Step ${step.n} checked`}
                      checked={ticked.has(index)}
                      className="fy-attn-step__box"
                      data-test-tick={index}
                      onChange={() => toggle(index)}
                      type="checkbox"
                    />
                  </label>
                  <span aria-hidden="true" className="fy-board-test__n">
                    {step.n}
                  </span>
                  <div className="fy-board-test__text">{renderProse(step.text, 'ferret')}</div>
                </li>
              );
            })}
          </ol>
        );
      })}
    </div>
  );
}

/** Who asked, when, and the chat it was said in: one quiet line. `mine`: the card already says whose ask it is, so only who wrote the task is left to say. */
export function AskOrigin({
  task,
  names,
  now,
  onOpenSession,
  mine = false,
}: {
  readonly task: TaskView;
  readonly names: FerretNames;
  readonly now: number;
  readonly onOpenSession: (sessionId: string) => void;
  readonly mine?: boolean;
}) {
  const origin = askOrigin(task, names, ageLabel(task.createdAt, now));
  const who = mine ? (origin.who === 'you' ? null : `written by ${origin.who}`) : `from ${origin.who}`;
  const via = origin.via === null ? null : `via ${origin.via}`;
  const said = [[who, via].filter(part => part !== null).join(' '), origin.age].filter(
    part => part !== null && part !== '',
  );
  return (
    <span data-kind="ask-origin">
      {said.join(' · ')}
      {origin.sessionId === null ? null : (
        <>
          {said.length === 0 ? null : ' · '}
          <button
            className="fy-board-detail__link"
            onClick={() => onOpenSession(origin.sessionId as string)}
            type="button"
          >
            {origin.chat}
          </button>
        </>
      )}
    </span>
  );
}

export function AskSection({
  task,
  names,
  renderProse = taskProse,
}: {
  readonly task: TaskView;
  readonly names: FerretNames;
  readonly renderProse?: ProseRenderer;
}) {
  return (
    <>
      <blockquote className="fy-board-detail__ask">{renderProse(askWords(task.ask.text), 'person')}</blockquote>
      {task.clarifications.length === 0 ? null : (
        <ul className="fy-board-detail__list" data-kind="clarifications">
          {task.clarifications.map(clarification => (
            <li key={`${clarification.at}:${clarification.text}`}>
              <span className="fy-board-detail__quiet">
                Clarified by{' '}
                {clarification.by.kind !== 'owner'
                  ? 'a ferret'
                  : clarification.by.via === 'admin-token'
                    ? 'the admin token'
                    : 'you'}
                {clarification.by.kind === 'ferret' ? ` (${names(clarification.by.ferret)})` : ''}:{' '}
              </span>
              <div className="fy-board-detail__clarified">
                {renderProse(clarification.text, clarification.by.kind === 'owner' ? 'person' : 'ferret')}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function TermsTable({ terms }: { readonly terms: TaskView['terms'] }) {
  if (terms.length === 0) return <p className="fy-board-detail__quiet">No terms spelled out yet.</p>;
  return (
    <table className="fy-board-detail__terms">
      <thead>
        <tr>
          <th scope="col">Term</th>
          <th scope="col">Meaning</th>
        </tr>
      </thead>
      <tbody>
        {terms.map(entry => (
          <tr key={entry.term}>
            <th scope="row">{entry.term}</th>
            <td>{taskProse(entry.meaning, 'ferret')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface ChildLine {
  readonly task: TaskView;
  readonly laneName: string;
}

export function ChildrenList({
  lines,
  now,
  onOpen,
}: {
  readonly lines: readonly ChildLine[];
  readonly now: number;
  readonly onOpen: (id: string) => void;
}) {
  if (lines.length === 0) return <p className="fy-board-detail__quiet">No sub-tasks.</p>;
  return (
    <ul className="fy-board-detail__list" data-kind="children">
      {lines.map(({ task, laneName }) => (
        <li key={task.id}>
          <button className="fy-board-detail__link" onClick={() => onOpen(task.id)} type="button">
            {task.title}{' '}
            <ItemNumber
              facts={taskNumberFacts(task, laneName)}
              kind="task"
              text={formatTaskRef({ id: task.id })}
              within
            />
          </button>
          <span className="fy-board-detail__quiet">
            {' '}
            · {laneName} · {task.activity}
            {ageLabel(task.lastTouchedAt, now) === null ? '' : ` · ${ageLabel(task.lastTouchedAt, now)}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function DependencyChips({ task, onOpen }: { readonly task: TaskView; readonly onOpen: (id: string) => void }) {
  const waiting = new Set(task.blockedBy.map(ref => formatTaskRef(ref)));
  if (task.dependsOn.length === 0 && task.blocks.length === 0) return null;
  return (
    <div className="fy-board-detail__chips">
      {task.dependsOn.length === 0 ? null : (
        <fieldset aria-label="Depends on" className="fy-board-detail__chiprow">
          {task.dependsOn.map(dependency => {
            const label = formatTaskRef(dependency.task);
            return (
              <span className="fy-board-chip" data-waiting={waiting.has(label) ? '' : undefined} key={label}>
                <button className="fy-board-chip__open" onClick={() => onOpen(dependency.task.id)} type="button">
                  {label} · until {dependency.until}
                  {dependency.override === undefined ? '' : ' · overridden'}
                </button>
              </span>
            );
          })}
        </fieldset>
      )}
      {task.blocks.length === 0 ? null : (
        <fieldset aria-label="Blocks" className="fy-board-detail__chiprow">
          <span className="fy-board-detail__quiet">Blocks</span>
          {task.blocks.map(ref => (
            <span className="fy-board-chip" key={formatTaskRef(ref)}>
              <button className="fy-board-chip__open" onClick={() => onOpen(ref.id)} type="button">
                {formatTaskRef(ref)}
              </button>
            </span>
          ))}
        </fieldset>
      )}
    </div>
  );
}

const Anchor = ({ value }: { readonly value: string }) =>
  isWebLink(value) ? (
    <TextLink className="fy-board-detail__anchor" href={value}>
      {linkLabel(value)}
      <ExternalLink aria-hidden="true" size={10} />
    </TextLink>
  ) : (
    <code>{value}</code>
  );

export function LinksSection({
  task,
  runningOn,
  repoOrder = [],
}: {
  readonly task: TaskView;
  readonly runningOn: readonly RunningOnMachine[];
  /** The project's repo order (`owner/name`, first merges first), so a many-repo card lists its PRs the way they merge. */
  readonly repoOrder?: readonly string[];
}) {
  const { branch, docs, onMerge } = task.links;
  const prs = prsInMergeOrder(prHistory(task), repoOrder);
  const setLine = prSetLine(prs);
  const empty =
    prs.length === 0 && branch === null && docs.length === 0 && onMerge === undefined && task.shippedIn === null;
  if (empty) return <p className="fy-board-detail__quiet">No PR, branch or doc linked yet.</p>;
  return (
    <ul className="fy-board-detail__list" data-kind="links">
      {setLine === null ? null : (
        <li data-kind="pr-set">
          <strong>{setLine}</strong>
          <span className="fy-board-detail__quiet"> · merge top to bottom</span>
        </li>
      )}
      {prs.map(pr => {
        const line = prLine(pr);
        return (
          <li data-tone={line.tone} key={pr.url}>
            <BoardIcon name={prIconName(pr)} />{' '}
            <TextLink className="fy-board-detail__anchor" href={pr.url}>
              {pr.repo}#{pr.number}
            </TextLink>
            <span className="fy-board-detail__quiet">
              {' '}
              · {line.state}
              {line.checks === null ? '' : ` · ${line.checks}`}
              {pr.releasedIn === null ? '' : ` · in ${pr.releasedIn.version}`}
            </span>
          </li>
        );
      })}
      {onMerge === undefined ? null : <li data-kind="on-merge">{onMergeWords(onMerge)}</li>}
      {task.shippedIn === null ? null : (
        <li data-kind="shipped">
          Shipped in <strong>{task.shippedIn.version}</strong>
          {runningOn.length === 0 ? null : (
            <ul aria-label="Running on" className="fy-board-detail__running">
              {runningOn.map(machine => (
                <li data-has={machine.has ? 'yes' : 'no'} key={machine.daemonId}>
                  {machine.machine}:{' '}
                  {machine.has
                    ? `running ${machine.version}`
                    : machine.version === null
                      ? 'version unknown'
                      : `still on ${machine.version}`}
                </li>
              ))}
            </ul>
          )}
        </li>
      )}
      {branch === null ? null : (
        <li>
          <GitBranch aria-hidden="true" size={11} /> <Anchor value={branch} />
        </li>
      )}
      {docs.map(doc => (
        <li key={doc}>
          <Anchor value={doc} />
        </li>
      ))}
    </ul>
  );
}

/** The icon that says where a PR stands, for the header's one-line meta and the Links list alike. */
export const prIconName = (pr: TaskView['links']['prs'][number]) =>
  pr.state === 'merged'
    ? 'pr-merged'
    : pr.state === 'closed'
      ? 'pr-closed'
      : pr.draft
        ? 'pr-draft'
        : pr.checks === 'failing'
          ? 'pr-fail'
          : pr.checks === 'pending'
            ? 'pr-pending'
            : 'pr-pass';

/** The task's history as a timeline, newest first: who, what, how long ago, and the note behind it muted below. */
export function HistorySection({
  task,
  names,
  now,
}: {
  readonly task: TaskView;
  readonly names: FerretNames;
  readonly now: number;
}) {
  const rows = historyRows(task.history, names);
  return (
    <ol className="fy-board-timeline">
      {rows.map(entry => (
        <li
          className="fy-board-timeline__row"
          data-minor={entry.minor ? '' : undefined}
          data-type={entry.type}
          key={entry.seq}
        >
          <Avatar name={entry.actor} />
          <div className="fy-board-timeline__what">
            <p className="fy-board-timeline__line">
              <strong {...(entry.actorNote === null ? {} : { title: entry.actorNote })}>{entry.actor}</strong>
              {entry.actorNote === null ? null : (
                <span className="fy-board-detail__quiet" data-kind="actor-note">
                  {' '}
                  ({entry.actorNote})
                </span>
              )}{' '}
              {plainWords(entry.text)}
              <span className="fy-board-detail__quiet"> · {ageLabel(entry.at, now) ?? ''}</span>
            </p>
            {entry.detail === null ? null : (
              <div className="fy-board-detail__detail">{taskProse(entry.detail, entry.by)}</div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** One row of the asks: a button that opens the ask where the Agenda is offered, else the same words with nothing to open. */
function AskRow({
  id,
  onOpen,
  children,
}: {
  readonly id: string;
  readonly onOpen: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  if (onOpen === undefined) return <span className="fy-board-detail__askrow">{children}</span>;
  return (
    <button className="fy-board-detail__askrow" data-ask-open={id} onClick={onOpen} type="button">
      {children}
    </button>
  );
}

/**
 * The task's asks, one row each: blocking first, then open, then answered. A list is only a list: a row opens the
 * ask in the Agenda (the same view a `!A5` click opens), where it is answered; nothing is answered here.
 */
export function AsksList({
  asks,
  names,
  onOpen,
}: {
  readonly asks: TaskAsks;
  readonly names: FerretNames;
  /** Open one ask in the Agenda, by the ferret whose agenda holds it. Absent where the Agenda is not offered: the rows are plain words. */
  readonly onOpen?: ((ferret: string, id: string) => void) | undefined;
}) {
  if (asks.open.length === 0 && asks.resolved.length === 0) {
    return asks.reading ? (
      <Loading kind="bar" label="Reading the questions…" />
    ) : (
      <p className="fy-board-detail__quiet">No questions yet.</p>
    );
  }
  return (
    <ul className="fy-board-detail__list" data-kind="asks">
      {asks.open.map(row => (
        <li data-state={row.blocking ? 'blocking' : 'open'} key={`${row.ferret}/${row.id}`}>
          <AskRow id={row.id} onOpen={onOpen === undefined ? undefined : () => onOpen(row.ferret, row.id)}>
            <strong>{row.blocking ? 'Blocking' : 'Open'}</strong> ·{' '}
            {row.item === null ? `${row.id} from ${names(row.ferret)}` : askHeading(row.item)}
          </AskRow>
        </li>
      ))}
      {asks.resolved.map(({ sessionId, item }) => (
        <li data-state="resolved" key={`${sessionId}/${item.id}:${item.resolvedAt}`}>
          <AskRow id={item.id} onOpen={onOpen === undefined ? undefined : () => onOpen(sessionId, item.id)}>
            <strong>{item.disposition === 'dismissed' ? 'Dismissed' : 'Answered'}</strong> · {askHeading(item)}
            {item.resolutionNote === null ? null : (
              <span className="fy-board-detail__quiet"> · {item.resolutionNote}</span>
            )}
          </AskRow>
        </li>
      ))}
    </ul>
  );
}
