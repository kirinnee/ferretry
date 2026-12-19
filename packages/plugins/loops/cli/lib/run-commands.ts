import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { RoundRunRowSchema, type RoundRunRow } from '../../contract/index.ts';

const OK = 0;
const USAGE = 2;

type RunVerb = 'round start' | 'round stop' | 'round status';

const renderRun = (row: RoundRunRow): string =>
  `${[
    `${row.task}  ${row.state}${row.state === 'active' && row.pause !== 'none' ? ` (pausing for an emergency: ${row.pause})` : ''}${row.reason === null ? '' : `  (${row.reason})`}`,
    `lead     ${row.lead}`,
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
export function buildRunVerbs(client: PluginClient, io: TerminalIo): Record<RunVerb, VerbHandler> {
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
      const repo = repoText === undefined ? undefined : /^([^/\s]+)\/([^/\s]+)$/u.exec(repoText);
      if (repoText !== undefined && repo === null) return usage('--repo is owner/name');
      const row = RoundRunRowSchema.parse(
        await client.call('POST /v1/rounds/:task/start', {
          params: { task },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
          body: {
            folder,
            runtimes: {
              builder,
              ...(fixer === undefined ? {} : { fixer }),
              ...(verifier === undefined ? {} : { verifier }),
              reviewers,
            },
            ...(repo === undefined || repo === null ? {} : { repo: { owner: repo[1], name: repo[2] } }),
            ...(branch === undefined ? {} : { branch }),
            ...(lead === undefined ? {} : { lead }),
          },
        }),
      );
      print(row, invocation);
      return OK;
    },
    'round stop': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      const [reason] = wordsOf(invocation, 'reason');
      const row = RoundRunRowSchema.parse(
        await client.call('POST /v1/rounds/:task/stop', {
          params: { task },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
          body: reason === undefined ? {} : { reason },
        }),
      );
      print(row, invocation);
      return OK;
    },
    'round status': async invocation => {
      const task = taskOf(invocation);
      if (task === undefined) return usage('name the task (for example F12)');
      print(RoundRunRowSchema.parse(await client.call('GET /v1/rounds/:task/run', { params: { task } })), invocation);
      return OK;
    },
  };
}
