// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/session.py (context_block, environment) and src/freehand/mcp.py (note) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; the facts (environment, instruction files, skills) come from the agent core's SessionEnv and `readInstructions`, and the MCP note names `fy-mcp`.

const INSTRUCTIONS_MAX_CHARS = 40_000;

interface InstructionFile {
  readonly kind: 'user_instructions' | 'project_instructions';
  readonly path: string;
  readonly text: string;
}

interface SkillEntry {
  readonly name: string;
  readonly description: string;
  readonly path: string;
}

export interface ContextFacts {
  readonly cwd: string;
  readonly os: string;
  readonly shell: string;
  /** `YYYY-MM-DD` in the machine's local time. */
  readonly date: string;
  readonly gitRoot: string | null;
  readonly files: readonly InstructionFile[];
  readonly skills: readonly SkillEntry[];
  readonly mcpServers: readonly string[];
}

export function environmentLines(f: ContextFacts): string {
  const lines = [`cwd: ${f.cwd}`, `os: ${f.os}`, `shell: ${f.shell} (commands run in bash -lc)`, `date: ${f.date}`];
  if (f.gitRoot) lines.push(`git repository: ${f.gitRoot}`);
  return lines.join('\n');
}

/** The note about MCP: names, and how a bash command reaches them. */
export function mcpNote(names: readonly string[], command: string): string {
  return (
    '<mcp_servers>\nMCP servers the person has set up, reached from bash: ' +
    `\`${command} <server>\` lists a server's tools, \`${command} <server> <tool>\` shows one with its ` +
    `input schema, and \`${command} <server> <tool> '<JSON arguments>'\` calls it (use '{}' for none).\n` +
    `${names.map(n => `- ${n}`).join('\n')}\n</mcp_servers>`
  );
}

/** Python's `str.strip()` on the instruction text. */
const strip = (s: string): string => s.trim();

/** Environment and instructions, sent once at the start of a session as part of the first user message. Nothing is added for what is not there. */
export function contextBlock(
  f: ContextFacts,
  mcpCommand = 'fy-mcp',
  maxChars: number = INSTRUCTIONS_MAX_CHARS,
): string {
  const parts = [`<environment>\n${environmentLines(f)}\n</environment>`];
  for (const file of f.files) {
    const chars = Array.from(file.text);
    const text =
      chars.length > maxChars
        ? `${chars.slice(0, maxChars).join('')}\n…[truncated; full file: ${file.path}]`
        : file.text;
    parts.push(`<${file.kind} path="${file.path}">\n${strip(text)}\n</${file.kind}>`);
  }
  if (f.skills.length > 0) {
    const rows = f.skills.map(s => `- ${s.name}: ${s.description} (${s.path})`).join('\n');
    parts.push(
      '<skills>\nInstructions the person keeps for particular kinds of task, one file each. Read a ' +
        `file when your task matches its description.\n${rows}\n</skills>`,
    );
  }
  if (f.mcpServers.length > 0) parts.push(mcpNote(f.mcpServers, mcpCommand));
  return `<context>\n${parts.join('\n')}\n</context>\n\n`;
}
