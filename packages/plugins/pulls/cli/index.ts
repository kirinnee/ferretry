import {
  type CliContext,
  endpointsClient,
  implementCli,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import { FerretPullEndpoints, type FerretPull } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { branchOfFolder } from './branch.ts';
import { projectLines } from './project-lines.ts';
import { logCommand, statusLines } from './render.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

const wantsJson = (invocation: VerbInvocation): boolean => invocation.options.json === true;

/**
 * PRs & CI (cli half): `fy pr status` and `fy pr logs`, as seen from inside a ferret. The folder's branch is read here
 * (the daemon runs no git); the daemon alone decides which project, repository and account that branch belongs to, and
 * refuses another ferret's id. Merging is not here: it asks for consent elsewhere.
 */
export function prVerbs(context: CliContext<typeof manifest>): {
  readonly 'pr status': VerbHandler;
  readonly 'pr logs': VerbHandler;
  readonly 'project status': VerbHandler;
} {
  const { io } = context;
  const pulls = endpointsClient(FerretPullEndpoints, context.client);

  /** This ferret's id, or `undefined` after saying that this is no ferret. */
  const self = (verb: string): string | undefined => {
    const ferret = context.env?.['FY_SESSION_ID'];
    if (ferret !== undefined && ferret !== '') return ferret;
    io.err(`fy ${verb} works from inside a ferret: this terminal is not one.\n`);
    return undefined;
  };

  /** The answer for THIS ferret's folder, or `undefined` after saying why not. */
  const read = async (): Promise<FerretPull | undefined> => {
    const ferret = self('pr');
    const cwd = context.env?.['PWD'];
    if (ferret === undefined) return undefined;
    if (cwd === undefined || !cwd.startsWith('/')) {
      io.err('Ferretry could not tell which folder you are in.\n');
      return undefined;
    }
    const branch = await branchOfFolder(cwd, context);
    return await pulls.forFerret({
      params: { ferret },
      query: { folder: cwd, ...(branch === undefined ? {} : { branch }) },
    });
  };

  return {
    'pr status': async invocation => {
      const answer = await read();
      if (answer === undefined) return FAILED;
      if (wantsJson(invocation)) io.out(`${JSON.stringify(answer, null, 2)}\n`);
      else io.out(`${statusLines(answer).join('\n')}\n`);
      return answer.outcome === 'unavailable' ? FAILED : OK;
    },

    'project status': async invocation => {
      const ferret = self('project status');
      if (ferret === undefined) return FAILED;
      const answer = await pulls.projectForFerret({ params: { ferret } });
      if (wantsJson(invocation)) io.out(`${JSON.stringify(answer, null, 2)}\n`);
      else io.out(`${projectLines(answer).join('\n')}\n`);
      return answer.outcome === 'unavailable' ? FAILED : OK;
    },

    'pr logs': async invocation => {
      const answer = await read();
      if (answer === undefined) return FAILED;
      if (answer.outcome !== 'pull') {
        io.err(`${statusLines(answer).join('\n')}\n`);
        return FAILED;
      }
      const wanted = invocation.options['job'];
      const job =
        typeof wanted === 'string' && wanted !== ''
          ? answer.failedJobs.find(each => each.id === wanted)
          : answer.failedJobs[0];
      if (typeof wanted === 'string' && wanted !== '' && job === undefined && !/^[0-9]{1,20}$/u.test(wanted)) {
        io.err('--job takes a job id: the number `fy pr status` lists.\n');
        return USAGE;
      }
      const id = job?.id ?? (typeof wanted === 'string' && wanted !== '' ? wanted : undefined);
      if (id === undefined) {
        io.out(
          answer.ci === 'running' || answer.ci === 'queued'
            ? 'No job has failed yet: CI is still going.\n'
            : 'No failed job to read.\n',
        );
        return OK;
      }
      // The log route (Pulls' CI logs) is not here yet: name the exact command that prints it through Ferretry's gh.
      const command = logCommand(id);
      if (wantsJson(invocation)) io.out(`${JSON.stringify({ job: id, command })}\n`);
      else io.out(`${job === undefined ? 'Job' : job.name} (${id}): run this to read its log\n  ${command}\n`);
      return OK;
    },
  };
}

export default implementCli(manifest, { build: context => ({ verbs: prVerbs(context) }) });
