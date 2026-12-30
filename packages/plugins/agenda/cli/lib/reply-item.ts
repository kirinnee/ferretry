import { AskIdSchema, askReference, stripAskReferenceSigil } from '@ferretry/core-asks/contract/v2';

interface ReplyClient {
  call(
    route: string,
    request: {
      readonly params: Readonly<Record<string, string>>;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ): Promise<unknown>;
}

/**
 * `fy agenda reply ^A3 "…"`: a ferret answers what the owner asked back ON the item. The item's question and options stay as they are; the daemon
 * puts the words beside the item, gives the turn back to the owner and says so. Whether anything was asked is the daemon's to say.
 */
export class ReplyItemController {
  constructor(
    private readonly client: ReplyClient,
    private readonly io: { success(message: string): void },
  ) {}

  async reply(typed: string | undefined, words: readonly string[]): Promise<void> {
    const usage = 'name the item and write your answer: fy agenda reply ^A3 "<your answer to what they asked>"';
    if (typed === undefined || typed.trim() === '') throw new Error(usage);
    const parsed = AskIdSchema.safeParse(stripAskReferenceSigil(typed.trim()));
    if (!parsed.success) throw new Error(`"${typed}" is no agenda item: write its number, like A3`);
    const text = words.join(' ').trim();
    if (text === '') throw new Error(usage);
    const answered = (await this.client.call('POST /v1/agendas/:id/reply', {
      params: { id: parsed.data },
      body: { text },
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    })) as { readonly open?: unknown } | undefined;
    this.io.success(
      `your answer is on ${askReference(parsed.data)}: it is back with the owner, the question and its options as they were`,
    );
    // The ferret may have read two questions and answered both in one: it says so, in one line, with this same command.
    if (typeof answered?.open === 'string')
      this.io.success(
        `one more question of theirs is open: ${JSON.stringify(answered.open)}. Answered already? Say so in one line with the same command.`,
      );
  }
}
