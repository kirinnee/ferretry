/**
 * THE PAGE "GitHub": what it reads and how one press is saved. A person's own act (a ferret never reaches these routes):
 * the press names ONE row and one word, and only `acts.<row>` is sent to the one config writer, so a change that waits in the
 * same file for another row is neither put into effect nor dropped by it. What loosens is judged by Gate's judge exactly as
 * `PUT /v1/config/file` asks it, so a press towards On waits for the passkey and the tighter version stays in effect.
 */
import { ApiError, countConfigProblems, type ConfigPort } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type GhActSave,
  type GhActSaveAnswer,
  type GhActsView,
  GhActsEndpoints,
  GH_ROWS,
  type GhRow,
  ghRulesOf,
  GitAccountsConfigFile,
  settingOf,
  standingOf,
} from '../../contract/index.ts';

export type GhActsConfig = Pick<ConfigPort, 'etag' | 'file' | 'fileState' | 'writeAsOwner'>;

const CHANGED = 'config/git-accounts.yaml changed since it was read; read it again and redo the change';

/** The page as the file stands now: every row at the word a ferret would meet, never the text of the file. */
export async function readGhActs(config: GhActsConfig): Promise<GhActsView> {
  const status = config.fileState(GitAccountsConfigFile);
  const rules = ghRulesOf(config.file(GitAccountsConfigFile)?.acts, { state: status.state, inEffect: status.inEffect });
  const rows = Object.fromEntries(
    (Object.keys(GH_ROWS) as GhRow[]).map(row => [row, standingOf(row, rules)]),
  ) as GhActsView['rows'];
  return {
    etag: await config.etag(GitAccountsConfigFile),
    rows,
    damaged: rules.damaged,
    problem: status.state === 'invalid',
    waiting: status.state === 'held' ? [...status.sentences] : [],
  };
}

/** What this plugin keeps in order: one save at a time, the comparison and the write in the same turn. */
export function ghActsSave(config: GhActsConfig): (body: GhActSave) => Promise<GhActSaveAnswer> {
  let turn: Promise<unknown> = Promise.resolve();
  return async body => {
    const mine = turn.then(() => apply(config, body));
    turn = mine.then(
      () => undefined,
      () => undefined,
    );
    return await mine;
  };
}

async function apply(config: GhActsConfig, body: GhActSave): Promise<GhActSaveAnswer> {
  // The press says what the row stood at when it began; what is in effect now must be that, or nothing is written
  // (a lowering somebody made since would otherwise be put back up).
  if (settingOf(body.row, config.file(GitAccountsConfigFile)?.acts ?? {}) !== body.from)
    throw new ApiError(409, CHANGED, 'config_conflict');
  const outcome = await config.writeAsOwner(
    GitAccountsConfigFile,
    undefined,
    { patch: { acts: { [body.row]: body.setting } }, within: ['acts'] },
    { ifMatch: body.etag },
  );
  if (outcome.kind === 'conflict') throw new ApiError(409, CHANGED, 'config_conflict');
  if (outcome.kind === 'refused') {
    // Only a COUNT: an issue's words can quote the file's own text.
    const count = Math.max(1, countConfigProblems(outcome.issues));
    throw new ApiError(
      422,
      `config/git-accounts.yaml does not check (${String(count)} ${count === 1 ? 'problem' : 'problems'}); nothing was written`,
      'config_invalid',
    );
  }
  return { ...(await readGhActs(config)), outcome: outcome.kind === 'held' ? 'pending' : 'applied' };
}

/** `GET` and `PATCH /v1/git-accounts/gh-acts`. */
export function ghActsRoutes(config: GhActsConfig) {
  const save = ghActsSave(config);
  return serveEndpoints(GhActsEndpoints, {
    read: async () => await readGhActs(config),
    save: async ({ body }) => await save(body),
  });
}
