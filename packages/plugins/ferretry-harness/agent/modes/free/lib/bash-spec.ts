// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (tool_specs, _tool_specs) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the one tool is a Ferretry ToolSpec.
import type { JsonSchema, ToolSpec } from '../../../../contract/index.ts';

/** The words of the required `description` argument, verbatim from upstream. */
const DESCRIPTION_ARGUMENT =
  'Required: a clear, concise description of what this command does, in active voice and in the ' +
  "person's language. Never use words like 'complex' or 'risk'; just describe what it does. " +
  "Use plain words, not internal reasoning. Do not echo the command's text, flags or file paths: " +
  'the person often reads this description without seeing the command. ' +
  'For simple commands (git, npm, standard CLI tools), keep it brief (about 5–10 English words, ' +
  "or similarly concise in the person's language): " +
  "ls → 'List files in current directory'; git status → 'Show working tree status'; " +
  "npm install → 'Install package dependencies'. " +
  'For commands harder to parse at a glance (pipes, obscure flags, etc.), add enough context to ' +
  "clarify what they do: find . -name '*.tmp' -delete → 'Find and delete temporary files recursively'; " +
  "git reset --hard origin/main → 'Discard all local changes and match remote main'; " +
  "curl -s url | jq '.data[]' → 'Fetch JSON from URL and extract data array elements'.";

/** The description of the bash tool, naming the account commands run as. */
function bashDescription(user: string): string {
  return (
    `Run a bash command (bash -lc) as ${user} in the workdir from config.json. Returns combined stdout+stderr and the ` +
    'exit code; the process group is killed after timeout_s seconds (default from config.json). For a job that ' +
    'should keep running, start it detached and log to a file: nohup CMD > LOG 2>&1 &  then read LOG later.'
  );
}

/** The input schema, key order as upstream's `tool_specs` leaves it (description is added after timeout_s, and last in `required`). */
function bashInputSchema(): JsonSchema {
  return {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeout_s: { type: 'integer', description: 'seconds before the command is killed' },
      description: { type: 'string', description: DESCRIPTION_ARGUMENT },
    },
    required: ['command', 'description'],
    additionalProperties: false,
  };
}

export function bashToolSpec(user: string): ToolSpec {
  return { name: 'bash', description: bashDescription(user), input: bashInputSchema(), kind: 'execute' };
}

/** The same tool in the Responses `function` shape upstream sends, for the golden test. */
export function bashFunctionSpec(user: string): JsonSchema {
  return { type: 'function', name: 'bash', description: bashDescription(user), parameters: bashInputSchema() };
}
