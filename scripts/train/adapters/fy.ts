/** `FyPort` over the `fy` CLI: messages to the leads, the owner's agenda (only for owner action), the board task. */
import type { FyPort, NotifyKind } from '../ports.ts';
import type { Runner } from './runner.ts';

export class FyAdapter implements FyPort {
  constructor(private readonly runner: Runner) {}

  async send(lead: string, kind: NotifyKind, message: string): Promise<boolean> {
    const result = await this.runner.run(['fy', 'send', lead, '--kind', kind, message]);
    return result.status === 0;
  }

  async agenda(input: { readonly title: string; readonly ask: string }): Promise<void> {
    await this.runner.run(['fy', 'agenda', 'add', '--title', input.title, '--kind', 'todo', input.ask]);
  }

  /** `status.now` is the one line; the task's other fields are left alone (a merge patch). */
  async boardStatus(task: string, line: string): Promise<void> {
    const shown = await this.runner.run(['fy', 'task', 'show', task, '--yaml']);
    const revision = /^revision: (\d+)/mu.exec(shown.stdout)?.[1];
    if (revision === undefined) throw new Error(`fy task show ${task}: no revision in the answer`);
    await this.runner.run(['fy', 'task', 'patch', task, '--file', '-'], {
      input: JSON.stringify({ revision: Number(revision), status: { now: line } }),
    });
  }

  async boardLink(task: string, prUrl: string): Promise<void> {
    await this.runner.run(['fy', 'task', 'link', task, '--pr', prUrl]);
  }
}
