/**
 * EVERY WISH GETS ITS TASK (docs/board.md), the two words the Board says to a ferret at the moments its harness asks (`ferret.work-rule`):
 *
 * - beside a message of the owner's: triage a wish that is work before the first command, with the one command for it;
 * - before a commit, a push, a pull request or a helper: that no task of the ferret is triaged, with the command that cures it.
 *
 * It is said only to a ferret the owner started, where the board is on and the ferret may make tasks. It never holds what it cannot judge:
 * a helper and a loop's ferret count by the work they were given, a task that ended on the owner's last wish still covers what it
 * left, and whatever cannot be read goes on.
 */
import { formatTaskRef, type Task } from '../../../contract/index.ts';
import { isUntriaged } from '../work/quick-path.ts';
import { isTriaged } from '../work/triage-first.ts';
import { lastOrder, type Sent, wishGoesIn } from './owner-messages.ts';

/** How many open tasks the note names. */
const NAMED = 3;

export interface WorkRulePorts {
  /** Whether the owner started this ferret, and no other ferret did. A ferret that is not known here is not. */
  readonly ownersOwn: (ferret: string) => Promise<boolean>;
  /** Whether the board of this ferret is on and it may make tasks. */
  readonly boardOn: (ferret: string) => Promise<boolean>;
  /** The open tasks it owns or works on. */
  readonly open: (ferret: string) => Promise<readonly Task[]>;
  /** The task it is on, open or ended. */
  readonly focus: (ferret: string) => Promise<Task | undefined>;
  /** What it was sent since it started, in any order. */
  readonly sent: (ferret: string) => Promise<readonly Sent[]>;
  readonly binary: string;
}

const command = (binary: string, target: string, kind: string): string =>
  `\`${binary} task triage ${target} --kind ${kind} --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2 to 5 words>"\``;

/** What stands beside a message of the owner's. Short on purpose: it is read with every one. */
export const wishNote = (binary: string, open: readonly Task[]): string => {
  const named = open
    .slice(0, NAMED)
    .map(task => `${formatTaskRef(task)} ${task.title}`)
    .join(', ');
  return [
    'Ferretry: before your first command, look for a wish in this message that is work: find out, fix, make, do once, watch.',
    `Each such wish gets its own task first: ${command(binary, '--new', '<discovery|make|act|watch>')}.`,
    'Cause or way unknown ("why is X broken, fix it"): discovery. "Watch this", "tell me when": watch.',
    ...(named === '' ? [] : [`If it only goes on with an open task (${named}), stay on that one.`]),
    'No task: a question about what is there, a thank you, a setting of Ferretry.',
  ].join(' ');
};

/** Why a commit waits, with the one command after which it goes. */
export const handOverRefusal = (binary: string, untriaged: Task | undefined): string =>
  `No open task of yours is triaged, so this waits. Run ${command(binary, untriaged?.id ?? '--new', '<make|act|discovery|watch>')}, then the same command again. Nothing is lost.`;

/** When a task was last moved, as its story says it: for one that is over, when it ended. */
const movedAt = (task: Task): number =>
  Date.parse(task.history.findLast(event => event.type === 'staged')?.at ?? task.createdAt);

export class WorkRule {
  constructor(private readonly ports: WorkRulePorts) {}

  private async applies(ferret: string): Promise<boolean> {
    return (await this.ports.ownersOwn(ferret)) && (await this.ports.boardOn(ferret));
  }

  /** What the ferret reads beside the message that goes in now. */
  async note(ferret: string): Promise<string | undefined> {
    if (!(await this.applies(ferret)) || !wishGoesIn(await this.ports.sent(ferret))) return undefined;
    return wishNote(this.ports.binary, (await this.ports.open(ferret)).filter(isTriaged));
  }

  /** Why the ferret may not hand work over now; `undefined`: it may. */
  async handOver(ferret: string): Promise<string | undefined> {
    if (!(await this.applies(ferret))) return undefined;
    const open = await this.ports.open(ferret);
    if (open.some(isTriaged)) return undefined;
    const focus = await this.ports.focus(ferret);
    if (focus !== undefined && isTriaged(focus)) {
      const order = lastOrder(await this.ports.sent(ferret));
      if (order === undefined || movedAt(focus) >= Date.parse(order.at)) return undefined;
    }
    return handOverRefusal(this.ports.binary, open.find(isUntriaged));
  }
}
