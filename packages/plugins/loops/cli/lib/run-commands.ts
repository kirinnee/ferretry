import {
  endpointsClient,
  type PluginClient,
  type TerminalIo,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import { LoopsEndpoints, type RoundRunRow, SHORT_PLAN_LETTERS } from '../../contract/index.ts';
import type { ReadText } from './rebuild-commands.ts';

const OK = 0;
const USAGE = 2;

type RunVerb = 'round start' | 'round stop' | 'round status';

const renderRun = (row: RoundRunRow): string =>
  `${[
    `${row.task}  ${row.state}${row.reason === null ? '' : `  (${row.reason})`}`,
    `lead     ${row.lead}`,
    ...(row.config.loop === undefined ? ['loop     an older kind, which is gone: only to read'] : []),
    `folder   ${row.config.folder}`,
    `builder  ${row.config.runtimes.builder}   fixer ${row.config.runtimes.fixer ?? row.config.runtimes.builder}`,
    `reviewer ${row.config.runtimes.reviewers.join(', ')}`,
    ...(row.config.repo === undefined
      ? []
      : [`repo     ${row.config.repo.owner}/${row.config.repo.name} @ ${row.config.branch ?? '?'}`]),
  ].join('\n')}\n`;

const wordsOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : [];
};

/** `fy round start|stop|status` (E10): put a make task on rounds, stop them, read where they stand. */
export function buildRunVerbs(
  client: PluginClient,
  io: TerminalIo,
  readText?: ReadText,
): Record<RunVerb, VerbHandler> {
  const api = endpointsClient(LoopsEndpoints, client);
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const taskOf = (invocation: VerbInvocation): string | undefined => {
    const task = invocation.args[0];
    return task === undefined || task === '' ? undefined : task;
  };
  const print = (row: RoundRunRow, invocation: VerbInvocation): void =>
    io.out(invocation.options.json === true ? JSON.stringify(row) : renderRun(row));
  return {
    'round start': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const [builder] = wordsOf(invocation, 'builder');
      const [folder] = wordsOf(invocation, 'folder');
      const reviewers = wordsOf(invocation, 'reviewer');
      if (builder === undefined || folder === undefined || reviewers.length === 0)
        return usage('--folder, --builder and at least one --reviewer are required');
      const [fixer] = wordsOf(invocation, 'fixer');
      const [verifier] = wordsOf(invocation, 'verifier');
      const [repoText] = wordsOf(invocation, 'repo');
      const [branch] = wordsOf(invocation, 'branch');
      const [lead] = wordsOf(invocation, 'lead');
      // A tiny task's three lines are read from a file here, as `fy task spec --file` reads its own: never text on the command line.
      const [planFile] = wordsOf(invocation, 'plan');
      let plan: string | undefined;
      if (planFile !== undefined) {
        if (readText === undefined) return usage('this shell cannot read the plan: pass it where files can be read');
        // A letter is at most four bytes: a file past that many times the limit is too long whatever it holds (the daemon holds the letters).
        const most = SHORT_PLAN_LETTERS * 4;
        plan = await readText(planFile, most + 1).catch(() => undefined);
        if (plan === undefined) return usage(`${planFile} cannot be read: check the path of the plan`);
        if (Buffer.byteLength(plan, 'utf8') > most)
          return usage(`${planFile} is too long for three lines: shorten the plan`);
      }
      const repo = repoText === undefined ? undefined : /^([^/\s]+)\/([^/\s]+)$/u.exec(repoText);
      if (repoText !== undefined && repo === null) return usage('--repo is owner/name');
      const row = await api.startRounds({
        params: { task },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
        body: {
          folder,
          runtimes: {
            builder,
            ...(fixer === undefined ? {} : { fixer }),
            ...(verifier === undefined ? {} : { verifier }),
            reviewers: [...reviewers],
          },
          ...(repo === undefined || repo === null
            ? {}
            : { repo: { owner: repo[1] as string, name: repo[2] as string } }),
          ...(branch === undefined ? {} : { branch }),
          ...(lead === undefined ? {} : { lead }),
          ...(plan === undefined ? {} : { plan }),
        },
      });
      print(row, invocation);
      return OK;
    },
    'round stop': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const [reason] = wordsOf(invocation, 'reason');
      const row = await api.stopRounds({
        params: { task },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
        body: reason === undefined ? {} : { reason },
      });
      print(row, invocation);
      return OK;
    },
    'round status': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      print(await api.roundRun({ params: { task } }), invocation);
      return OK;
    },
  };
}
