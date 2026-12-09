import type { ToolHost, ToolOutcome, ToolSpec } from '../../contract/index.ts';

/** Two tool hosts as one: the first wins a name both list, so a built-in tool can never be shadowed by an MCP server's. */
export function mergeHosts(first: ToolHost, second: ToolHost): ToolHost {
  const list = (): readonly ToolSpec[] => {
    const names = new Set(first.list().map(spec => spec.name));
    return [...first.list(), ...second.list().filter(spec => !names.has(spec.name))];
  };
  return {
    list,
    call(name: string, input: unknown, signal: AbortSignal): Promise<ToolOutcome> {
      return (first.list().some(spec => spec.name === name) ? first : second).call(name, input, signal);
    },
  };
}
