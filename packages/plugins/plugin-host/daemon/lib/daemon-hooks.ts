import { z } from 'zod';
import { AddedJobSchema, AddedToolSchema } from '@ferretry/kernel/contract';
import type { ProxyRequest, ProxyResponse } from './running.ts';
import { AddedCommandSchema, CommandAnswerSchema } from '../../contract/hook-tools.ts';
import { MAX_BODY_BYTES } from './channel.ts';

export { CommandAnswerSchema };

const LocalName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u);
const Command = AddedCommandSchema;
const Tool = AddedToolSchema;
const Job = AddedJobSchema;

export interface AddedDaemonHooks {
  readonly commands: readonly z.infer<typeof Command>[];
  readonly tools: readonly z.infer<typeof Tool>[];
  readonly jobs: readonly z.infer<typeof Job>[];
}

const Declarations = z.looseObject({
  actions: z
    .looseObject({ cli: z.array(Command).max(100).default([]), agentTools: z.array(Tool).max(100).default([]) })
    .default({ cli: [], agentTools: [] }),
  jobs: z.array(Job).max(50).default([]),
});

/** Added hooks cannot replace built-in names. Only this parsed, approved declaration is made live. */
export function readDaemonHooks(id: string, raw: unknown): AddedDaemonHooks {
  const parsed = Declarations.parse(raw);
  const commands = parsed.actions.cli;
  const tools = parsed.actions.agentTools;
  const jobs = parsed.jobs;
  for (const command of commands) {
    const words = command.verb.split(' ');
    if (words[0] !== `x-${id}` || words.some(word => !/^[a-z][a-z0-9-]*$/u.test(word)))
      throw new Error(`added commands must start with x-${id} and contain plain command words`);
    if (command.alias !== undefined) throw new Error('an added command cannot alias a built-in command');
  }
  for (const tool of tools)
    if (!tool.name.startsWith(`${id.replaceAll('-', '_')}_`))
      throw new Error(`added tools must start with ${id.replaceAll('-', '_')}_`);
  for (const [kind, names] of [
    ['command', commands.map(command => command.verb)],
    ['tool', tools.map(tool => tool.name)],
    ['job', jobs.map(job => job.id)],
  ] as const)
    if (new Set(names).size !== names.length) throw new Error(`an added ${kind} is declared twice`);
  return { commands, tools, jobs };
}

export const HookCallSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('command'),
    name: z.string().min(1).max(120),
    args: z.array(z.string().max(8000)).max(100),
    options: z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string())])),
  }),
  z.strictObject({ kind: z.literal('tool'), name: z.string().min(1).max(100), input: z.json() }),
  z.strictObject({ kind: z.literal('job'), name: LocalName }),
]);
export type HookCall = z.infer<typeof HookCallSchema>;

export const ToolAnswerSchema = z.strictObject({
  text: z.string().max(1_000_000),
  isError: z.boolean().optional(),
  data: z.json().optional(),
});

/** Uses the existing bounded request channel, with a method no external added route is allowed to serve. */
export function hookRequest(call: HookCall): ProxyRequest {
  const body = JSON.stringify(HookCallSchema.parse(call));
  if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) throw new Error('the plugin hook input is too large');
  return { method: 'HOOK', path: '/__hooks', query: '', headers: {}, body };
}

export function hookAnswer(response: ProxyResponse): unknown {
  if (response.status !== 200) throw new Error(`the plugin hook failed (${String(response.status)})`);
  return JSON.parse(response.body);
}
