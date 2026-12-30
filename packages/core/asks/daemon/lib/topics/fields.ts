import { z } from 'zod';
import {
  ANSWER_IN_APP,
  AnswerIdSchema,
  AnswerInputSchema,
  AskForbiddenError,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
  RequestMetaSchema,
  TopicBodySchema,
  digestOf,
  isDevice,
  isOwner,
  type AskRef,
  type RequestMeta,
} from '../../../contract/v2/index.ts';
import { unwrap, type AsksStorePort } from '../store/ports.ts';
import { idNumber, idText } from '../store/rows.ts';
import { spokeWord } from './joining.ts';
import { projectionOfTopic, storedTopic } from './existing.ts';
import type { TopicsService } from './service.ts';
import { planObject, rewriteObject, sizeProblem, type ObjectDb, type ObjectWrite } from './statements.ts';

const GrantSchema = z.strictObject({
  topic: AskIdSchema,
  autonomy: TopicBodySchema.shape.autonomy.unwrap(),
  proof: z.strictObject({ answerId: AnswerIdSchema }),
});
const LABELS = { own: 'Keep going on its own', ask: 'Ask me every time' } as const;

interface ProofRow {
  readonly ask_id: number;
  readonly kind: string;
  readonly raiser: string;
  readonly raise_key: string | null;
  readonly by: string;
  readonly answer_json: string;
  readonly options_json: string | null;
  readonly state: string;
}

/** Plugin reads and an owner answer's narrowly scoped grant. A caller's asserted value never grants authority. */
export class TopicFieldsService {
  constructor(
    private readonly deps: {
      readonly store: AsksStorePort;
      readonly topics: Pick<TopicsService, 'readTopic'>;
      readonly asks: { exclusive<T>(ref: AskRef, run: () => Promise<T>): Promise<T> };
      readonly clock: { now(): string };
      readonly publish: { changed(payload: { readonly ask: ReturnType<typeof AskIdSchema.parse> }): void };
      /** Whether topics are on for the topic's lead ferret. Off, or a switch that cannot be read: a stored "own" counts as "ask" (the right stays shut). */
      readonly topicsOn?: (ferret: string) => Promise<boolean>;
    },
  ) {}

  async topicFields(topic: AskRef) {
    // A topic joined into another speaks with the word of the END of the chain (narrowed by the join: it goes on by itself only if all did);
    // its pinned suggestions stay its own, they count for its own tasks only.
    const asked = AskIdSchema.parse(topic);
    const own = await this.deps.topics.readTopic(asked, { existing: false });
    const endId = own?.joinedInto === undefined ? asked : own.joinedInto;
    const read = endId === asked ? own : await this.deps.topics.readTopic(endId, { existing: false });
    if (read === undefined || read.state !== 'open') return undefined;
    // A right never outlives the switch: while the topic's lead has topics off, "own" is read as "ask" here, the one place every reader asks.
    const shut =
      read.lead !== undefined &&
      this.deps.topicsOn !== undefined &&
      !(await this.deps.topicsOn(read.lead).catch(() => false));
    return {
      autonomy: shut ? 'ask' : read.topic.autonomy,
      pinned: (own ?? read).topic.pinned,
      title: read.topic.title,
    };
  }

  async setTopicAutonomy(
    caller: string,
    topic: AskRef,
    autonomy: 'own' | 'ask',
    proof: { readonly answerId: string },
    meta: RequestMeta,
  ): Promise<void> {
    const grant = GrantSchema.parse({ topic, autonomy, proof });
    RequestMetaSchema.parse(meta);
    const { store } = this.deps;
    await this.deps.asks.exclusive(grant.topic, async () => {
      const used = await store.one<{ caller: string; topic_id: number; autonomy: string }>({
        sql: 'SELECT caller, topic_id, autonomy FROM ask_topic_autonomy_answers WHERE answer_id = ?',
        params: [grant.proof.answerId],
      });
      if (used !== undefined) {
        if (used.caller !== caller || used.topic_id !== idNumber(grant.topic) || used.autonomy !== grant.autonomy)
          throw new AskForbiddenError('that autonomy answer was already used for another grant');
        return;
      }
      const answer = await store.one<ProofRow>({
        sql: `SELECT a.ask_id, k.kind, a.raiser, a.raise_key, a.by, a.answer_json, k.options_json, k.state
              FROM ask_acts a JOIN asks k ON k.id = a.ask_id WHERE a.answer_id = ?`,
        params: [grant.proof.answerId],
      });
      if (
        answer === undefined ||
        answer.raiser !== caller ||
        answer.state !== 'answered' ||
        !isOwner(answer.by) ||
        !new RegExp(`^board\\.autonomy:${grant.topic}(?::r[1-9][0-9]*)?$`).test(answer.raise_key ?? '')
      )
        throw new AskForbiddenError(
          'autonomy needs an owner answer to this caller’s board.autonomy ask for this topic',
        );
      const picked = AnswerInputSchema.parse(JSON.parse(answer.answer_json));
      if (picked.effect !== 'choose' || !(await this.#offered(answer, picked.choice, grant.autonomy)))
        throw new AskForbiddenError('the owner’s chosen option does not grant that topic autonomy');
      // Said once more where the answer is READ: one that was recorded before the rule, or by another way, still lets no topic go on by itself.
      if (grant.autonomy === 'own' && !isDevice(answer.by)) throw new AskForbiddenError(ANSWER_IN_APP);
      const row = await store.ask(idNumber(grant.topic));
      if (row === undefined || row.kind !== 'topic' || row.state !== 'open') throw new AskNotFoundError(topic);
      const object = await store.one<ObjectDb>(planObject(row.id));
      if (object === undefined) throw new AskRefusedError('the topic has no document', 'invalid');
      const body = storedTopic(row, object.body_json);
      const { title, premise, context } = body;
      const write: ObjectWrite = {
        kind: 'topic',
        title,
        premise,
        context,
        document: { ...projectionOfTopic({ ...body, autonomy: grant.autonomy }), tabs: body.tabs },
        topicId: null,
        urgency: row.urgency,
      };
      const at = this.deps.clock.now();
      const problem = sizeProblem(write, at);
      if (problem !== undefined) throw new AskRefusedError(problem, 'too_large');
      const changed = body.autonomy !== grant.autonomy;
      const done = await store.commit({
        request: {
          caller,
          requestId: `topic-autonomy:${grant.proof.answerId}`,
          digest: digestOf('topic.autonomy', grant),
          result: '{}',
        },
        statements: [
          ...(changed ? rewriteObject({ id: row.id, version: row.version, write, reopen: false, at, by: caller }) : []),
          spokeWord(row.id, at),
          {
            sql: 'INSERT INTO ask_topic_autonomy_answers (answer_id, caller, topic_id, autonomy) VALUES (?, ?, ?, ?)',
            params: [grant.proof.answerId, caller, row.id, grant.autonomy],
            expectChanges: 1,
          },
        ],
        changes: changed ? [{ entity: 'ask', id: idText(row.id), tombstone: false }] : [],
      });
      unwrap(done);
      if (changed) this.deps.publish.changed({ ask: idText(row.id) });
    });
  }

  /**
   * Whether the owner's pick is the option that grants `autonomy`: an AGENDA's choice is the id of one of its current round's options
   * (the ids `own` and `ask`), an older flat ask's is the label of one of its options. Either way the option must be one the question offered.
   */
  async #offered(answer: ProofRow, choice: string | undefined, autonomy: 'own' | 'ask'): Promise<boolean> {
    if (choice === undefined) return false;
    if (answer.kind === 'agenda') {
      const object = await this.deps.store.one<ObjectDb>(planObject(answer.ask_id));
      if (object === undefined) return false;
      const rounds = z
        .object({
          rounds: z.array(
            z.object({
              action: z.object({ type: z.string(), options: z.array(z.object({ id: z.string() })).optional() }),
            }),
          ),
        })
        .safeParse(JSON.parse(object.body_json));
      const options = rounds.success ? (rounds.data.rounds.at(-1)?.action.options ?? []) : [];
      return choice === autonomy && options.some(option => option.id === choice);
    }
    const options = z.array(z.object({ label: z.string() })).parse(JSON.parse(answer.options_json ?? '[]'));
    return choice === LABELS[autonomy] && options.some(option => option.label === choice);
  }
}
