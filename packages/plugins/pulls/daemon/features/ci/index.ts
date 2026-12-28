import type { GithubClient } from '../../adapters/github/client.ts';
import { JobLogCache, jobLogHandler } from './log-route.ts';
import { CiReader } from './reader.ts';
import { type CiRouteDeps, runHandler, runsHandler } from './routes.ts';

export interface CiServices {
  readonly github: GithubClient;
  readonly nowMs: () => number;
  readonly projects: CiRouteDeps['projects'];
  readonly accounts: CiRouteDeps['accounts'];
  readonly redaction: CiRouteDeps['redaction'];
}

export { JobLogCache };

/** CI data (r9 E8): a pull request's or branch's runs, one run with its jobs, steps and timing, and one job's log. */
export function ciHandlers(services: CiServices, logs: JobLogCache = new JobLogCache()) {
  const deps: CiRouteDeps = {
    reader: new CiReader(services.github, services.nowMs),
    projects: services.projects,
    accounts: services.accounts,
    redaction: services.redaction,
  };
  return { runs: runsHandler(deps), run: runHandler(deps), jobLog: jobLogHandler(deps, logs) };
}
