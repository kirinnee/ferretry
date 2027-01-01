import { RulesDoneSchema, type RulesRead, RulesReadSchema, type Rule } from '../../contract/rules.ts';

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
const SHOW = (item?: string): string =>
  item === undefined
    ? 'Show your waiting rules on ONE open got-it item you raised for them alone, with no answer on it: it closes by itself when all are decided. `fy agenda rule on <item>`. Put a second rule on that same item.'
    : `Your waiting rules are shown on ^${item}. Keep a second rule on that same item.`;
const GOT_IT =
  'Got it only acknowledges the item; it never approves a rule. After that press, read `fy agenda rules` and put any still waiting on one open item again.';
const HOLDS = 'It is kept for this session; your helpers do not see it: tell them.';
/** What stands under a rule that waits: nothing a ferret writes down holds as the owner's before their yes. */
const WAITS =
  "It WAITS for the owner's yes, which they give under Rules beside your chat. Until then it is your own note: be careful by it, it allows nothing and it stops no work of yours.";

/** The rules as every verb prints them: what the owner approved, and apart what waits for their yes. */
const listed = ({ inForce, waiting }: Pick<RulesRead, 'inForce' | 'waiting'>): readonly string[] => [
  `Rules in force now (${String(inForce.length)}):`,
  ...inForce.map(each => `  ${line(each)}`),
  ...(waiting.length === 0
    ? []
    : [
        `Waiting for the owner's yes (${String(waiting.length)}), they allow nothing yet:`,
        ...waiting.map(
          each => `  ${line(each)}${each.replaces === undefined ? '' : `  [takes the place of ${each.replaces}]`}`,
        ),
      ]),
];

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
        done.same === true ? `Already kept as ${rule.id}: nothing new was made.` : `Rule ${rule.id} written down.`,
        ...(rule.approvedAt === undefined ? [WAITS] : []),
        ...listed(done),
        COMPARE,
        HOLDS,
        ...(done.waiting.length === 0 ? [] : [SHOW(done.agendaItem), GOT_IT]),
        '',
      ].join('\n'),
    );
  }

  async replace(id: string, words: string): Promise<void> {
    const done = await this.send({ action: 'replace', id, words });
    const fresh = done.rule as Rule;
    this.io.out(
      [
        fresh.replaces === undefined
          ? `${id} is replaced by ${fresh.id}.`
          : `${fresh.id} is written down for ${fresh.replaces}, which holds until the owner's yes.`,
        ...(fresh.approvedAt === undefined ? [WAITS] : []),
        ...listed(done),
        ...(done.waiting.length === 0 ? [] : [SHOW(done.agendaItem), GOT_IT]),
        '',
      ].join('\n'),
    );
  }

  async on(item: string): Promise<void> {
    const done = await this.send({ action: 'on', item: item.replace(/^[!^]/u, '') });
    this.io.out(
      [`Your rules are shown on ^${done.agendaItem ?? item}. Keep a second rule on that same item.`, GOT_IT, ''].join(
        '\n',
      ),
    );
  }

  async drop(id: string): Promise<void> {
    const done = await this.send({ action: 'drop', id });
    this.io.out([`${id} no longer holds.`, ...listed(done), ''].join('\n'));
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
        ...(read.damaged !== undefined ? [] : listed(read)),
        ...(all && (read.ended?.length ?? 0) > 0
          ? ['Ended:', ...(read.ended ?? []).map(rule => `  ${ended(rule)}`)]
          : []),
        '',
      ].join('\n'),
    );
  }
}
