import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  formatTaskRef,
  MAX_NOTICE_WAIT_MS,
  type NoticeList,
  NoticeListSchema,
  type NoticeTakeResponse,
  NoticeTakeResponseSchema,
  type NoticeTold,
  parseTaskRef,
  type PullNotice,
} from '../../contract/index.ts';
import { ferretNames } from './board-controller.ts';
import type { FerretNames } from './board-render.ts';
import { refuse } from './errors.ts';
import type { BoardGateway, BoardOutput } from './ports.ts';

const UNITS: Readonly<Record<string, number>> = { m: 1, h: 60 };
const MOST_MINUTES = MAX_NOTICE_WAIT_MS / 60_000;

const numberOf = (word: string): number => {
  const number = Number(word.replace(/^[#nN]/u, ''));
  return Number.isSafeInteger(number) && number > 0
    ? number
    : refuse(`${word} is not the number of a notice; \`fy notice ls\` shows them`);
};

const minutesOf = (until: string | undefined): number => {
  const [, count = '', unit = ''] = /^(\d{1,4})([mh])$/u.exec(until?.trim() ?? '') ?? [];
  const minutes = Number(count) * (UNITS[unit] ?? 0);
  return minutes > 0 && minutes <= MOST_MINUTES
    ? minutes
    : refuse('say for how long with --until, as 30m or 2h (at most 24h)');
};

/** Who has it now, by the last step of its way up (docs/board.md "Not taken in time goes one step further"). */
const NOT_TAKEN: Readonly<Record<NoticeTold['step'], (name: string) => string>> = {
  first: () => 'open, told, not taken yet',
  again: () => 'open, told twice, not taken yet',
  lead: name => `open, not taken in time, its lead ${name} was told`,
  owner: () => 'open, taken by nobody, the owner has it now',
};

/** How it stands: taken and by whom, told and to whom, or only listed. */
const standing = ({ taken, told, quiet, waitsFor }: PullNotice, names: FerretNames = id => id): string => {
  if (taken !== undefined) {
    const end = taken.until === undefined ? '' : ` until ${taken.until}`;
    return taken.why === undefined ? `taken${end}` : `waits on purpose${end}: ${taken.why}`;
  }
  if (waitsFor === 'owner') return 'on the owner’s agenda';
  if (quiet === true) return 'from before this machine began to look; nobody is told';
  const last = told.at(-1);
  return last === undefined ? 'open' : NOT_TAKEN[last.step](names(last.to));
};

/** `acme/app#12`: its host is said only where it is not GitHub's own. */
const shortOf = ({ pull }: Pick<PullNotice, 'pull'>): string => pull.replace(/^github\.com\//u, '');

/** One line for each notice: its number, the pull request, what is true, how it stands. */
export const noticeLines = ({ notices }: NoticeList, names?: FerretNames): readonly string[] =>
  notices.length === 0
    ? ['no pull request waits']
    : notices.map(each => {
        const task = each.task === undefined ? '' : ` (${formatTaskRef({ id: each.task })})`;
        return `${String(each.n)}  ${shortOf(each)}${task}: ${each.line} [${standing(each, names)}]`;
      });

const OF_TASK = {
  taken: 'you have it, for as long as you work and two hours more',
  over: 'over already, nothing to do',
};

/** What became of each number and each task that was named. */
const takenLines = ({ taken, over, tasks = [] }: NoticeTakeResponse): readonly string[] => [
  ...tasks.flatMap(({ id, is }) => (is === 'unknown' ? [] : [`${formatTaskRef({ id })}: ${OF_TASK[is]}`])),
  ...taken.map(each => `${String(each.n)}  ${shortOf(each)}: ${standing(each)}`),
  ...over.map(each => `${String(each.n)}  ${shortOf(each)}: over already, nothing to do`),
];

export async function listNotices(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  gateway: Pick<BoardGateway, 'ferrets'>,
  options: { readonly json: boolean },
): Promise<void> {
  const list = NoticeListSchema.parse(await client.call<unknown>('GET /v1/board/notices', {}));
  if (options.json) return output.success(JSON.stringify(list, null, 2));
  // The names are asked for only where a line names a lead; a daemon that cannot list ferrets leaves its id.
  const isWithLead = list.notices.some(each => each.told.at(-1)?.step === 'lead');
  const ferrets = isWithLead ? await gateway.ferrets().catch(() => []) : [];
  for (const line of noticeLines(list, ferretNames(ferrets))) output.success(line);
}

/** A task may be named beside the numbers, but not to wait for: `fy signal waiting` says that. */
const taskOf = (word: string, isWait: boolean): string | undefined => {
  const task = parseTaskRef(word);
  if (!task.ok) return undefined;
  if (isWait) refuse(`${word} is a task; say \`fy signal waiting --until 2h --on "<what>"\` to wait on purpose`);
  return task.value.id;
};

/** `fy notice take`, and with `wait` `fy notice wait`. A number or a task nobody knows, or that is another ferret's, is said and exits 1. */
export async function takeNotices(
  client: Pick<PluginClient, 'call'>,
  output: BoardOutput,
  words: readonly string[],
  options: {
    readonly json: boolean;
    readonly wait?: { readonly until: string | undefined; readonly why: string | undefined };
  },
): Promise<number> {
  if (words.length === 0) refuse('name the number of the notice; `fy notice ls` shows them');
  const { wait } = options;
  const why = wait?.why?.trim() ?? '';
  if (wait !== undefined && why === '') refuse('say what you wait for with --why');
  const isWait = wait !== undefined;
  const tasks = words.flatMap(word => taskOf(word, isWait) ?? []);
  const body = {
    notices: words.filter(word => taskOf(word, isWait) === undefined).map(numberOf),
    ...(tasks.length === 0 ? {} : { tasks }),
    ...(wait === undefined ? {} : { waitMinutes: minutesOf(wait.until), why }),
  };
  const answer = NoticeTakeResponseSchema.parse(await client.call<unknown>('POST /v1/board/notices/take', { body }));
  if (options.json) output.success(JSON.stringify(answer, null, 2));
  else for (const line of takenLines(answer)) output.success(line);
  const notYours = (answer.tasks ?? []).filter(({ is }) => is === 'unknown').map(({ id }) => formatTaskRef({ id }));
  if (notYours.length > 0) output.diagnostic(`no task of yours, nor of a ferret below you: ${notYours.join(', ')}`);
  if (answer.unknown.length > 0)
    output.diagnostic(`no notice of yours: ${answer.unknown.join(', ')}; \`fy notice ls\` shows them`);
  return answer.unknown.length + notYours.length === 0 ? 0 : 1;
}
