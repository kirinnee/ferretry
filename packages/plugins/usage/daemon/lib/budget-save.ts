import {
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type ConfigPort,
  countConfigProblems,
  jsonResponse,
} from '@ferretry/kernel/contract';
import { type BudgetSave, type BudgetSaveAnswer, BudgetSaveSchema, USAGE_CONFIG } from '../../contract/index.ts';
import { parseBody } from './body.ts';

/** What the save needs of the kernel: this plugin's own `usage.yaml`, through the one writer. */
export type BudgetSaveConfig = Pick<ConfigPort, 'etag' | 'file' | 'fileState' | 'writeAsOwner'>;

/** A budget entry or a zone in a canonical text, so two spellings of the same limits compare equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );

/** The login's own entry: a login called "constructor" has none, whatever the prototype holds. */
const ownEntry = (budgets: Readonly<Record<string, unknown>> | undefined, login: string): unknown =>
  budgets !== undefined && Object.hasOwn(budgets, login) ? budgets[login] : undefined;

const startedFromWhatIsInEffect = (
  inEffect:
    | { readonly budgets?: Readonly<Record<string, unknown>> | undefined; readonly timeZone?: string | undefined }
    | undefined,
  body: { readonly from?: unknown } & ({ readonly login: string } | { readonly timeZone: string }),
): boolean =>
  'login' in body
    ? canonical(ownEntry(inEffect?.budgets, body.login)) === canonical(body.from)
    : canonical(inEffect?.timeZone) === canonical(body.from);

/**
 * `PATCH /v1/usage/budget`: the person's own save of ONE login's budget, or of the time zone (docs/config-files.md, rule 3).
 *
 * Only the named login (or the zone) is sent to the writer, as the owner's patch, merged ONE level into `budgets`: the login's
 * whole entry is the unit, made to the version in effect AND to a change that waits in the same file, so
 * - a login nobody named never moves (a ferret's waiting raise for another login stays waiting: the waiting text takes the
 *   person's login too, so it has a NEW etag, and the etag read before the save confirms nothing);
 * - the login the person names replaces a waiting change of that same login (their newer word wins: decided by jamila), and
 *   the answer says so;
 * - what loosens is judged by Gate's own judge exactly as `PUT /v1/config/file` asks it (the same writer), so a caller that
 *   may not loosen gets the change HELD, never put into effect; a ferret and a warden never reach this code (a person route).
 * The answer is the version IN EFFECT afterwards, never the text on disk. A file that does not check is the WRITER's to handle
 * (PR 4234): a patch over it keeps its text, a loosening that must wait over a text that is no YAML is refused `422`, and the
 * answer's `problem` says the file has one.
 */
export function budgetSave(config: BudgetSaveConfig): (request: ApiRequest) => Promise<ApiResponse> {
  // ONE budget save at a time: the comparison with what the edit started from and the write happen in the same turn, so a save
  // that is queued or running can never lower the limit between them (over a text that is no YAML the etag does not move).
  // The chain goes on whether a save succeeded or failed, and each call runs in ITS OWN caller's context (the `.then` is made
  // inside the call), so Gate's judge still sees the caller of each one.
  let turn: Promise<unknown> = Promise.resolve();
  return async request => {
    const body = await parseBody(request, BudgetSaveSchema);
    const mine = turn.then(() => apply(config, body));
    turn = mine.then(
      () => undefined,
      () => undefined,
    );
    return await mine;
  };
}

async function apply(config: BudgetSaveConfig, body: BudgetSave): Promise<ApiResponse> {
  // The edit says what it STARTED FROM; what is in effect now must be that, or nothing is written (a lowering someone made since
  // would otherwise be put back up). Compared in the same turn as the write (see `budgetSave`); the etag covers a text that moves.
  if (body.from !== undefined && !startedFromWhatIsInEffect(config.file(USAGE_CONFIG), body))
    throw new ApiError(
      409,
      'usage.yaml changed since it was read; read it again and redo the change',
      'config_conflict',
    );
  const before = config.fileState(USAGE_CONFIG);
  const change =
    'login' in body
      ? { patch: { budgets: { [body.login]: body.budget ?? undefined } }, within: ['budgets'] }
      : { patch: { timeZone: body.timeZone } };
  const outcome = await config.writeAsOwner(
    USAGE_CONFIG,
    undefined,
    change,
    body.etag === undefined ? {} : { ifMatch: body.etag },
  );
  if (outcome.kind === 'conflict')
    throw new ApiError(
      409,
      'usage.yaml changed since it was read; read it again and redo the change',
      'config_conflict',
    );
  if (outcome.kind === 'refused') {
    // Only a COUNT, as `PUT /v1/config/file` says it: an issue's words can quote the file's own text (an unknown key is quoted raw,
    // with ESC, bidi marks and line breaks), and this answer is shown by a form and by fy.
    const count = Math.max(1, countConfigProblems(outcome.issues));
    throw new ApiError(
      422,
      `usage.yaml does not check (${String(count)} ${count === 1 ? 'problem' : 'problems'}); nothing was written`,
      'config_invalid',
    );
  }
  const cameIntoEffect = outcome.kind === 'written' ? outcome.loosened : [];
  const after = config.fileState(USAGE_CONFIG);
  const waiting = after.state === 'held' ? after.sentences : [];
  const inEffect = config.file(USAGE_CONFIG);
  const answer: BudgetSaveAnswer = {
    outcome: outcome.kind === 'held' ? 'pending' : 'applied',
    etag: outcome.etag,
    budgets: inEffect?.budgets ?? {},
    ...(inEffect?.timeZone === undefined ? {} : { timeZone: inEffect.timeZone }),
    waiting: [...waiting],
    // What the person's word TOOK OUT of a waiting change: its sentences that no longer wait, minus what came INTO effect with this
    // very save (the person saved the same raise and the judge let it in: the writer names it in `loosened`). Never a value.
    replaced:
      before.state === 'held'
        ? before.sentences.filter(sentence => !waiting.includes(sentence) && !cameIntoEffect.includes(sentence))
        : [],
    problem: after.state === 'invalid',
  };
  return jsonResponse(answer);
}
