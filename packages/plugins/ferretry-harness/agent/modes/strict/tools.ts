import type { ToolHost, ToolSpec } from '../../../contract/index.ts';

/** The tools the strict mode takes from the tools folder (D), by name. Anything else a host lists is MCP and stays. */
export const STRICT_TOOL_NAMES: readonly string[] = [
  'read',
  'write',
  'edit',
  'apply_patch',
  'grep',
  'glob',
  'bash',
  'todowrite',
  'webfetch',
  'skill',
];

/** Names upstream has that Ferretry leaves to its own machinery: subagents, questions, LSP, plan exit. */
const LEFT_OUT: readonly string[] = ['task', 'question', 'lsp', 'plan_exit', 'websearch', 'invalid'];

/**
 * Wraps the host it is given: the strict tool set plus whatever MCP tools came with it, nothing upstream left out.
 * The tools are used by NAME only; their behaviour belongs to the tools folder.
 */
export const strictTools = (host: ToolHost): ToolHost => {
  const allowed = (spec: ToolSpec): boolean => !LEFT_OUT.includes(spec.name);
  return {
    list: () => host.list().filter(allowed),
    call: (name, input, signal) =>
      LEFT_OUT.includes(name)
        ? Promise.resolve({ ok: false, text: `Unknown tool: ${name}` })
        : host.call(name, input, signal),
  };
};
