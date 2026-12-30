import {
  type ApplyingAnswer,
  type AsksApiV2,
  type AskFull,
  AskIdSchema,
  type RequestRaiseInput,
  isOwner,
  etagOf,
} from '@ferretry/core-asks/contract/v2';
import { type SignInRuleId, type SignInRuleRecord, SignInRuleIdSchema } from '../../../contract/routes/index.ts';

/** A question lasts fifteen minutes; only an unanswered one may come back, a day after it ended. */
const LIFE_MS = 15 * 60_000;
const AGAIN_MS = 86_400_000;
const PREFIX = 'accounts.rule-project-fill:';
const keyOf = (record: SignInRuleRecord): string => `${PREFIX}${record.body.id}:${record.body.revision}:`;

export interface ProjectFillRequest {
  readonly ask: string;
  readonly version: number;
  readonly etag: string;
  readonly raisedAt: string;
  readonly expiresAt: string;
}

type Requests = Pick<AsksApiV2, 'raiseRequest' | 'find' | 'show' | 'close' | 'closeIfRevision' | 'readAgenda'>;
interface ProjectFillDeps {
  readonly asks: Requests;
  readonly now: () => number;
  readonly name: (project: string) => Promise<string | undefined>;
  readonly current: (id: SignInRuleId, revision: number) => SignInRuleRecord | undefined;
  readonly decline: (id: SignInRuleId, revision: number) => Promise<void>;
  readonly mayDecline: (by: string) => Promise<boolean>;
}

/** The Request remembers its own life on disk. Its Allow never grants authority: only a fresh rule passkey can. */
export class ProjectFillRequests {
  readonly #flights = new Map<string, Promise<void>>();

  constructor(private readonly deps: ProjectFillDeps) {}

  ask(record: SignInRuleRecord, ferret: string): void {
    const key = keyOf(record);
    if (this.#flights.has(key)) return;
    const flight = this.#ask(record, ferret)
      .catch(() => undefined)
      .finally(() => this.#flights.delete(key));
    this.#flights.set(key, flight);
  }

  async flush(): Promise<void> {
    await Promise.all(this.#flights.values());
  }

  async #latest(record: SignInRuleRecord): Promise<AskFull | undefined> {
    const rows = await this.deps.asks.find({
      keyPrefix: keyOf(record),
      state: ['open', 'answered', 'dismissed', 'archived'],
      sort: '-at',
      limit: 1,
    });
    const row = rows.rows[0];
    return row === undefined ? undefined : await this.deps.asks.show(row.id);
  }

  async pending(record: SignInRuleRecord): Promise<ProjectFillRequest | undefined> {
    const full = await this.#latest(record);
    if (full?.state !== 'open' || this.deps.now() >= Date.parse(full.at) + LIFE_MS) return undefined;
    const agenda = await this.deps.asks.readAgenda?.(full.id);
    return {
      ask: full.id,
      version: full.version,
      etag: agenda?.etag ?? etagOf(full.id, full.version),
      raisedAt: full.at,
      expiresAt: new Date(Date.parse(full.at) + LIFE_MS).toISOString(),
    };
  }

  /** The passkey already checked. Take this Request before entering the rule queue, the same ordering a No uses. */
  async claim(request: ProjectFillRequest): Promise<boolean> {
    if (this.deps.now() >= Date.parse(request.expiresAt)) return false;
    const result = await this.deps.asks.closeIfRevision(
      AskIdSchema.parse(request.ask),
      request.version,
      { reason: 'approved', note: 'The rule was confirmed with a passkey.' },
      { requestId: `accounts.rule-project-fill:approve:${request.ask}:${request.version}` },
    );
    return result.consumed;
  }

  async #ask(record: SignInRuleRecord, ferret: string): Promise<void> {
    const { body } = record;
    if (body.scope.kind !== 'project' || this.deps.asks.raiseRequest === undefined) return;
    const latest = await this.#latest(record);
    const now = this.deps.now();
    if (latest !== undefined) {
      if (latest.closeReason !== undefined && latest.closeReason !== 'expired') return;
      // An explicit answer stands, including Allow when its passkey was dismissed. Settings can start that proof again.
      const agenda = await this.deps.asks.readAgenda?.(latest.id);
      if (latest.answer !== undefined && latest.closeReason !== 'expired' && agenda?.request?.expired === undefined)
        return;
      const expires = Date.parse(latest.at) + LIFE_MS;
      if (now < expires + AGAIN_MS) return;
      if (latest.state === 'open')
        await this.deps.asks.close(
          latest.id,
          { reason: 'expired' },
          { requestId: `${keyOf(record)}expire:${latest.id}` },
        );
    }
    const project = await this.deps.name(body.scope.project);
    if (project === undefined || this.deps.current(body.id, body.revision) !== record) return;
    const madeOn = body.createdAt.split('T')[0] ?? body.createdAt;
    const key = `${keyOf(record)}${now}`;
    const request: RequestRaiseInput = {
      title: 'Allow this sign-in rule for its project?',
      premise: `A sign-in rule you made on ${madeOn} for ${body.pins.placeKeys.join(', ')} in ${project} would now fill this sign-in for a ferret without asking. Allow it to fill by itself for ferrets of ${project}?`,
      context: `Account: ${body.pins.account}. Your passkey approves the same rule again, with the same fields, limits and end date. If less than an hour remains, renew the rule in Accounts instead. No keeps asking each time.`,
      urgency: 2,
      round: {
        action: {
          type: 'choice',
          options: [
            { id: 'allow', label: 'Allow', detail: 'Review the project and confirm with your passkey.' },
            { id: 'no', label: 'No', detail: 'Ask each time; do not ask this question again.' },
          ],
          recommended: 'no',
          why: 'Allow only if every ferret of this project may use this sign-in.',
        },
        after: 'Allow opens the rule’s passkey step. Nothing fills until that proof is complete.',
      },
      request: {
        place: 'request',
        cause: 'other',
        expiresAt: new Date(now + LIFE_MS).toISOString(),
        default: 'deny',
        problemKey: key,
        yes: ['allow'],
        unlocks: 'Opens the rule’s passkey step.',
      },
      raiseKey: key,
      waiting: ferret,
    };
    await this.deps.asks.raiseRequest(request, { requestId: `${key}:raise` });
  }

  /** Asks serializes competing answers before applying one: a second device receives its usual already-answered refusal. */
  readonly apply = async (answer: ApplyingAnswer): Promise<'applied' | { readonly refused: string }> => {
    if (!answer.raiseKey?.startsWith(PREFIX)) return 'applied';
    if (!isOwner(answer.by)) return { refused: 'Only the owner answers this sign-in request.' };
    const [rawId, rawRevision] = answer.raiseKey.slice(PREFIX.length).split(':');
    const id = SignInRuleIdSchema.safeParse(rawId);
    const revision = Number(rawRevision);
    const record = id.success ? this.deps.current(id.data, revision) : undefined;
    if (record === undefined || record.body.scope.kind !== 'project' || record.body.projectFill === true)
      return { refused: 'This rule changed. Read its current row in Accounts.' };
    const full = await this.deps.asks.show(answer.ask);
    if (full === undefined || this.deps.now() >= Date.parse(full.at) + LIFE_MS)
      return { refused: 'This request has ended. Nothing was approved.' };
    if (answer.answer.effect === 'choose' && answer.answer.choice === 'allow')
      return { refused: 'Use Allow it on the sign-in rule in Accounts, and confirm with your passkey first.' };
    if (!(answer.answer.effect === 'reject' || (answer.answer.effect === 'choose' && answer.answer.choice === 'no')))
      return { refused: 'Choose Allow or No on this request.' };
    try {
      if (!(await this.deps.mayDecline(answer.by)))
        return { refused: 'This device cannot change Accounts. Answer on another device.' };
      await this.deps.decline(record.body.id, record.body.revision);
      return 'applied';
    } catch {
      return { refused: 'Your No could not be saved. Try again.' };
    }
  };
}
