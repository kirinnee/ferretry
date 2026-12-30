import { RulesDoneSchema, RulesReadSchema, type Rule } from '../../contract/rules.ts';

/** What the verbs need of the daemon client. */
interface RulesClient {
  call(
    route: string,
    request?: {
      readonly params?: Record<string, string>;
      readonly query?: Record<string, string>;
      readonly body?: unknown;
      readonly headers?: Record<string, string>;
    },
  ): Promise<unknown>;
}

/** The time as the owner reads it: Pacific. */
export function pacific(at: string): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return at;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(time));
  return parts;
}

const line = (rule: Rule): string =>
  `${rule.id}  ${pacific(rule.at)}${rule.writtenBy === 'owner' ? '  (set by the owner)' : ''}  ${rule.words}`;

/** The two lines `add` ends with: the comparison happens now, by the ferret, with no model in the daemon. */
const COMPARE =
  "Same subject as an older one? `fy agenda rule replace <id> - <<'EOF'`, the words, `EOF`; two that clash and it is not clear which wins: ask on the agenda.";
const HOLDS = 'It holds for this session; your helpers do not see it: tell them.';
const NOTE_ONLY =
  'Kept as your own note, NOT confirmed by the owner: these words are not one whole sentence the owner sent you (a message of more than 50,000 letters is not read at all). If the owner said it, write their sentence exactly, whole; an own note allows nothing.';

/** `fy agenda rule add|replace|drop` and `fy agenda rules`: what the daemon decided, said back in plain words. */
export class RulesController {
  constructor(
    private readonly client: RulesClient,
    private readonly io: { out(text: string): void },
    private readonly ferret: string,
  ) {}

  private async send(action: Record<string, string>) {
    const answered = await this.client.call('POST /v1/ferrets/:ferretId/agenda-rules', {
      params: { ferretId: this.ferret },
      body: action,
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    });
    return RulesDoneSchema.parse(answered);
  }

  async add(words: string): Promise<void> {
    const done = await this.send({ action: 'add', words });
    const rule = done.rule as Rule;
    this.io.out(
      [
        done.same === true ? `Already in force as ${rule.id}: nothing new was made.` : `Rule ${rule.id} written down.`,
        `Rules in force now (${String(done.inForce.length)}):`,
        ...done.inForce.map(each => `  ${line(each)}`),
        ...(rule.source === 'ferret-note' && rule.writtenBy === 'ferret' ? [NOTE_ONLY] : []),
        COMPARE,
        HOLDS,
        '',
      ].join('\n'),
    );
  }

  async replace(id: string, words: string): Promise<void> {
    const done = await this.send({ action: 'replace', id, words });
    const fresh = done.rule as Rule;
    this.io.out(
      [
        `${id} is replaced by ${fresh.id}; only the new one is in force.`,
        ...(fresh.source === 'ferret-note' && fresh.writtenBy === 'ferret' ? [NOTE_ONLY] : []),
        `Rules in force now (${String(done.inForce.length)}):`,
        ...done.inForce.map(each => `  ${line(each)}`),
        '',
      ].join('\n'),
    );
  }

  async drop(id: string): Promise<void> {
    const done = await this.send({ action: 'drop', id });
    this.io.out(
      [
        `${id} no longer holds.`,
        `Rules in force now (${String(done.inForce.length)}):`,
        ...done.inForce.map(each => `  ${line(each)}`),
        '',
      ].join('\n'),
    );
  }

  async list(all: boolean): Promise<void> {
    const read = RulesReadSchema.parse(
      await this.client.call('GET /v1/ferrets/:ferretId/agenda-rules', {
        params: { ferretId: this.ferret },
        ...(all ? { query: { all: '1' } } : {}),
      }),
    );
    const ended = (rule: Rule): string =>
      `${line(rule)}  [ended ${pacific(rule.endedAt ?? '')} by ${rule.endedBy ?? '?'}${rule.replacedBy === undefined ? ', dropped' : `, replaced by ${rule.replacedBy}`}]`;
    this.io.out(
      [
        ...(read.damaged === undefined ? [] : [`The rules file is damaged and was left as it is: ${read.damaged}`]),
        // A damaged file is not "no rules": the line above says what is wrong, and nothing here may say there are none.
        ...(read.damaged !== undefined ? [] : [read.inForce.length === 0 ? 'No rules in force.' : 'Rules in force:']),
        ...read.inForce.map(rule => `  ${line(rule)}`),
        ...(all && (read.ended?.length ?? 0) > 0
          ? ['Ended:', ...(read.ended ?? []).map(rule => `  ${ended(rule)}`)]
          : []),
        '',
      ].join('\n'),
    );
  }
}
