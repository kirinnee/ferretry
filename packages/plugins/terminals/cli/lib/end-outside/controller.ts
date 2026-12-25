import type { EndpointsClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { END_OUTSIDE_MAX_PROCESSES, END_OUTSIDE_MAX_REASON, type TerminalsEndpoints } from '../../../contract/index.ts';
import { UsageError, Words, wholeNumber } from '../args.ts';
import type { IProcStart } from './ports.ts';

/**
 * `fy terminal end-outside --reason "…" <pid>…`: a ferret asks, ON PURPOSE, for processes outside its own group to be ended. It never
 * ends anything itself: the daemon raises ONE request and the person answers it, or a clean-up pass the person gave this ferret ends what
 * it covers. The numbers' starts are read here, at the moment of asking, so the daemon can tell a number used again from the process
 * the ferret meant.
 */
export class EndOutsideVerb {
  constructor(
    private readonly api: EndpointsClient<typeof TerminalsEndpoints>,
    private readonly io: TerminalIo,
    private readonly host: { readonly procs: IProcStart; readonly sessionId: string | undefined },
  ) {}

  async endOutside(invocation: VerbInvocation): Promise<number> {
    try {
      return await this.run(invocation);
    } catch (error) {
      this.io.err(`${error instanceof Error ? error.message : String(error)}\n`);
      return error instanceof UsageError ? 2 : 1;
    }
  }

  private async run(invocation: VerbInvocation): Promise<number> {
    const words = new Words(invocation);
    const session = (words.text('session', 's') ?? this.host.sessionId)?.trim();
    if (session === undefined || session === '')
      throw new UsageError('this is not running inside a ferret: pass --session <id>');
    if (words.on('status')) {
      const status = await this.api.endStatus({ params: { ferretId: session } });
      this.io.out(`${status.sentence}\n`);
      return 0;
    }
    const reason = words.text('reason', 'r')?.replace(/\s+/gu, ' ').trim();
    if (reason === undefined || reason === '')
      throw new UsageError('say why, in one line: fy terminal end-outside --reason "my dev server is stuck" <pid>…');
    if (reason.length > END_OUTSIDE_MAX_REASON)
      throw new UsageError(`the reason is at most ${END_OUTSIDE_MAX_REASON} characters`);
    const pids = [...new Set(words.args.map(word => wholeNumber(word, 'a process number')))];
    if (pids.length === 0)
      throw new UsageError('name the process numbers to end: fy terminal end-outside --reason "…" 4242 4243');
    if (pids.length > END_OUTSIDE_MAX_PROCESSES)
      throw new UsageError(`at most ${END_OUTSIDE_MAX_PROCESSES} processes in one request`);
    if (pids.some(pid => pid < 2)) throw new UsageError('a process number is 2 or more');

    const processes: { pid: number; startedAt: string }[] = [];
    for (const pid of pids) {
      const startedAt = await this.host.procs.startOf(pid);
      if (startedAt === undefined) throw new UsageError(`process ${String(pid)} is not running; nothing was asked`);
      processes.push({ pid, startedAt });
    }
    const answer = await this.api.endOutside({ params: { ferretId: session }, body: { reason, processes } });
    switch (answer.result) {
      case 'asked':
        this.io.out(
          `Asked (${answer.ask}). Nothing is ended unless the person says yes on the item; it ends by itself at ${answer.expiresAt}, and then nothing is ended. Ask what became of it with: fy terminal end-outside --status\n`,
        );
        return 0;
      case 'ended': {
        for (const row of answer.ended) this.io.out(`ended ${String(row.pid)} (${row.program})\n`);
        for (const row of answer.left) this.io.out(`left ${String(row.pid)} (${row.program}): ${row.why}\n`);
        return answer.left.length === 0 ? 0 : 1;
      }
      case 'refused': {
        this.io.err(
          `${answer.sentence}${answer.positions === undefined ? '' : ` (at: ${answer.positions.join(', ')})`}\n`,
        );
        return 1;
      }
    }
  }
}
