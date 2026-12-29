/** The words `fy loop` prints: short lines, the answer first, and "waits for the owner" said plainly when it does. */
import { SHOWN_COMMANDS } from '@ferretry/plugin-loops/contract';
import {
  formatLoopRef,
  type LoopHaltAnswer,
  type LoopRow,
  type LoopSettingsAnswer,
  type LoopWriteAnswer,
  type RunRow,
} from '@ferretry/plugin-loops/contract';

export const renderWrite = (answer: LoopWriteAnswer, what: string): string => {
  const ref = `${formatLoopRef(answer.id as never)} (${answer.slug})`;
  if (answer.outcome === 'applied')
    return `${what}: ${ref}${answer.sentences.length === 0 ? '' : `\nit loosened, and the owner's yes was in this call:\n${answer.sentences.map(s => `  - ${s}`).join('\n')}`}\n`;
  return [
    `waiting for the owner: ${ref} — nothing changes until they confirm it.`,
    ...answer.sentences.map(sentence => `  - ${sentence}`),
    '',
  ].join('\n');
};

const line = (row: LoopRow): string => {
  const next = row.nextAt === null ? '' : `  next ${row.nextAt}`;
  return `${formatLoopRef(row.id)}  ${row.state.padEnd(7)}  ${row.title}  [${row.project}]  by ${row.creator}${next}`;
};

export const renderList = (rows: readonly LoopRow[], halt: LoopHaltAnswer['halted']): string => {
  const banner =
    halt === null
      ? []
      : [`ALL LOOPS HALTED by ${halt.by} — nothing new starts (${SHOWN_COMMANDS.loopHalt()} lifts it)`];
  return `${[...banner, ...(rows.length === 0 ? ['no loops'] : rows.map(line))].join('\n')}\n`;
};

const trigger = (row: LoopRow): string => {
  const on = row.definition.on;
  if ('every' in on) return `every "${on.every}"${row.definition.tz === undefined ? '' : ` (${row.definition.tz})`}`;
  if ('event' in on) return `on ${on.event}`;
  if ('after' in on) return `${on.after} after the last run`;
  return 'manual';
};

export const renderShow = (row: LoopRow, runs: readonly RunRow[]): string =>
  [
    `${formatLoopRef(row.id)}  ${row.title}  (${row.slug}.yaml)`,
    `goal     ${row.goal}`,
    `state    ${row.state}${row.failClass === null ? '' : `  (last failure: ${row.failClass} x${String(row.failStreak)})`}`,
    `project  ${row.project}    creator ${row.creator}    runtime ${row.definition.runtime}`,
    `trigger  ${trigger(row)}`,
    `budget   ${JSON.stringify(row.definition.budget)}`,
    `stop     ${JSON.stringify(row.definition.stop)}`,
    runs.length === 0
      ? 'runs     none yet'
      : `runs     ${runs.map(run => `${run.runId} ${run.state}${run.outcome === null ? '' : `/${run.outcome}`}`).join(', ')}`,
    '',
  ].join('\n');

export const renderSettings = (answer: LoopSettingsAnswer): string => {
  const head = `${answer.scope === 'machine' ? 'machine ceiling' : `project ${answer.scope}`} (${answer.file === 'absent' ? 'no file: the defaults' : `file ${answer.file}`})`;
  const body = Object.entries(answer.settings).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`);
  // A project whose file names no `run.minutes` bounds no round role: say so, instead of a number that does not hold.
  const unset =
    answer.scope !== 'machine' && (answer.settings.run as { minutes?: unknown } | undefined)?.minutes === undefined
      ? ['  run.minutes: not set (a builder has 90 minutes, a reviewer 45, a repeating loop 30)']
      : [];
  const verdict =
    answer.outcome === undefined
      ? []
      : answer.outcome === 'held'
        ? ['waiting for the owner:', ...answer.sentences.map(sentence => `  - ${sentence}`)]
        : ['saved.'];
  return `${[head, ...body, ...unset, ...verdict].join('\n')}\n`;
};

export const renderHalt = (halt: LoopHaltAnswer['halted']): string =>
  halt === null ? 'loops may start\n' : `ALL LOOPS HALTED by ${halt.by} at ${new Date(halt.at).toISOString()}\n`;
