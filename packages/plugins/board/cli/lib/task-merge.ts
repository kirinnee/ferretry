/** `fy task merge`: several tasks about one thing become one, and one of them can stand by itself again. */
import {
  formatTaskRef,
  type TaskMergeRequest,
  type TaskMergeResponse,
  type TaskMergeUndoRequest,
} from '../../contract/index.ts';
import { requireTaskRef } from './board-request.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';

export interface TaskMergeGateway {
  join(into: string, request: TaskMergeRequest): Promise<TaskMergeResponse>;
  undo(old: string, request: TaskMergeUndoRequest): Promise<TaskMergeResponse>;
}

export interface TaskMergeOptions {
  readonly into?: string | undefined;
  readonly why?: string | undefined;
  readonly undo?: string | undefined;
  readonly json?: boolean | undefined;
}

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);
const refs = (ids: readonly string[]): string => ids.map(id => formatTaskRef({ id })).join(', ');
const said = (value: string | undefined): string | undefined => {
  const words = value?.trim();
  return words === '' ? undefined : words;
};

const listed = (lines: readonly string[]): readonly string[] => lines.map(line => `- ${line}`);

export async function mergeTasks(
  gateway: TaskMergeGateway,
  output: BoardOutput,
  from: readonly string[],
  options: TaskMergeOptions,
): Promise<void> {
  const why = said(options.why);
  if (options.undo !== undefined) {
    if (from.length > 0 || options.into !== undefined) refuse('--undo takes one task: fy task merge --undo F8');
    const old = requireTaskRef(options.undo, '--undo id').id;
    const answer = await gateway.undo(old, why === undefined ? {} : { why });
    if (options.json === true) return output.success(asJson(answer));
    return output.success(
      [
        `${refs(answer.tasks)} stands by itself again. What came to ${refs([answer.into])} after the join stays there.`,
        ...listed(answer.left),
      ].join('\n'),
    );
  }
  if (from.length === 0) refuse('name the tasks that go: fy task merge F8 --into F2 --why "<reason>"');
  if (options.into === undefined) refuse('name the task that goes on: --into F2');
  if (why === undefined) refuse('say why: --why "<reason>"');
  const into = requireTaskRef(options.into, '--into id').id;
  const answer = await gateway.join(into, { from: from.map(id => requireTaskRef(id).id), why });
  if (options.json === true) return output.success(asJson(answer));
  output.success(
    [
      `${refs(answer.tasks)} joined into ${refs([answer.into])}. For 30 days it can be taken back: ${answer.tasks
        .map(id => `fy task merge --undo ${id}`)
        .join(' · ')}`,
      ...listed(answer.left),
    ].join('\n'),
  );
}
