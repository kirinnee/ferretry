import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where a checkout of microsoft/FreeHand@ca0f28c may be; the golden tests that need it skip when it is absent. */
const UPSTREAM_DIR = process.env.FY_FREEHAND_UPSTREAM ?? '/tmp/claude-1000/briefs/rebuild/c58/fyh/upstream/freehand';
export const upstreamPresent = (): boolean => existsSync(join(UPSTREAM_DIR, 'src/freehand/prompt.md'));
export const upstreamFile = (rel: string): string => readFileSync(join(UPSTREAM_DIR, 'src/freehand', rel), 'utf8');

/** The string literals of a Python parenthesised expression, joined: `("a " "b" f"c {x}")` → `a bc {x}`. */
function literals(source: string): string {
  const out: string[] = [];
  const re = /f?"((?:[^"\\]|\\.)*)"/g;
  for (const m of source.matchAll(re)) out.push((m[1] ?? '').replace(/\\(.)/g, '$1'));
  return out.join('');
}

/** Between `"description": (` and its closing `),` in a slice of upstream's `agent.py`. */
function description(slice: string): string {
  const start = slice.indexOf('"description": (');
  const end = slice.indexOf('\n        ),', start);
  return literals(slice.slice(start + '"description": ('.length, end));
}

/** The bash tool exactly as `tool_specs("root")` builds it, read out of the pinned `agent.py` (no Python is run). */
export function upstreamBashSpec(user: string): unknown {
  const source = upstreamFile('runtime/agent.py');
  const specs = source.slice(source.indexOf('def tool_specs'), source.indexOf('TOOLS: list'));
  const [withDescription, base] = [
    specs.slice(0, specs.indexOf('def _tool_specs')),
    specs.slice(specs.indexOf('def _tool_specs')),
  ];
  const toolDescription = description(base).replace('{user}', user);
  const argumentDescription = description(withDescription);
  return {
    type: 'function',
    name: 'bash',
    description: toolDescription,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout_s: { type: 'integer', description: 'seconds before the command is killed' },
        description: { type: 'string', description: argumentDescription },
      },
      required: ['command', 'description'],
      additionalProperties: false,
    },
  };
}
