import type {
  ChannelKind,
  FerretHarness,
  FerretTailView,
  RecordedFamily,
  TailSendAccess,
} from '@ferretry/core-ferrets/contract';
import type { Clock } from '@ferretry/kernel/contract';
import type { LedgerRecord } from '../../../contract/index.ts';
import { attemptRead } from './attempt-read.ts';

/** Only a positively ready pane is admitted. Work, drafts, typing and slash commands keep today's Mailbox path. */
export async function typedAdmission(input: {
  readonly row: LedgerRecord;
  readonly family: RecordedFamily | undefined;
  /** The bounded current launch read, never a setting or a proof. Claude has no separate launch mode. */
  readonly launch: ChannelKind | undefined;
  readonly harness: Pick<FerretHarness, 'processIdentity' | 'observe'> | undefined;
  readonly view: FerretTailView | undefined;
  readonly port: Pick<TailSendAccess, 'up'> | undefined;
  readonly clock: Pick<Clock, 'after'>;
}): Promise<'typed' | undefined> {
  const { row, family, launch, harness, view, port, clock } = input;
  if (row.path === 'revive' || row.passive === true || row.held === true || row.message.trimStart().startsWith('/'))
    return undefined;
  if (
    view === undefined ||
    port?.up() !== true ||
    harness?.processIdentity === undefined ||
    harness.observe === undefined
  )
    return undefined;
  if (family !== 'claude' && !(family === 'codex' && launch === 'typed')) return undefined;
  const answer = await attemptRead(async () => await harness.observe!(), clock);
  if (answer?.ok !== true) return undefined;
  const pane = answer.value;
  return pane.alive &&
    !pane.dead &&
    pane.promptReady &&
    !pane.activeWork &&
    pane.compacting !== true &&
    pane.startupParked !== true &&
    pane.typing !== true &&
    pane.blockingPrompt === undefined &&
    (pane.draft ?? '').length === 0
    ? 'typed'
    : undefined;
}
