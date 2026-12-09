// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/skill.ts — MIT,
// Copyright (c) 2025 opencode. Changes: the skill service is a plain scan of the ferret home's skills folder
// (`<FY_AGENT_HOME>/skills/**/SKILL.md`, symlinks never followed, the file itself fenced); `listSkills` is exported so the
// strict mode can name them in the system prompt.
import type { Dirent } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/skill.txt' with { type: 'text' };
import { ToolError } from './errors';
import type { Fence } from './fence';
import type { Spill } from './truncate';
import type { StrictToolContext } from './types';

export interface SkillInfo {
  readonly name: string;
  readonly description?: string;
  readonly location: string;
  readonly content: string;
}

const schema = z.object({ name: z.string().describe('The name of the skill from available_skills') });

const MAX_DEPTH = 4;
const MAX_FILES = 10;

function parseFrontmatter(text: string): { readonly data: Record<string, string>; readonly body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: text };
  const data: Record<string, string> = {};
  for (const row of (match[1] as string).split(/\r?\n/)) {
    const kv = row.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    data[kv[1] as string] = (kv[2] as string).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { data, body: match[2] as string };
}

async function findSkillFiles(root: string, dir = '', depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) return [];
  let entries: Dirent[];
  try {
    entries = await readdir(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await findSkillFiles(root, rel, depth + 1)));
    else if (entry.isFile() && entry.name === 'SKILL.md') out.push(rel);
  }
  return out;
}

export async function listSkills(
  ctx: Pick<StrictToolContext, 'home' | 'skillsDir'>,
  fence?: Fence,
): Promise<SkillInfo[]> {
  const root = ctx.skillsDir ?? join(ctx.home, 'skills');
  const skills: SkillInfo[] = [];
  for (const rel of await findSkillFiles(root)) {
    const location = join(root, rel);
    try {
      const real = fence ? (await fence.resolveRead(location)).real : location;
      const { data, body } = parseFrontmatter(await readFile(real, 'utf8'));
      const name = data.name || dirname(rel).split('/').pop() || '';
      if (!name || name === '.') continue;
      skills.push({ name, description: data.description, location, content: body });
    } catch {
      // an unreadable or fenced-off skill is simply not offered
    }
  }
  return skills;
}

async function sampleFiles(dir: string, limit: number): Promise<string[]> {
  const out: string[] = [];
  const visit = async (rel: string, depth: number): Promise<void> => {
    if (out.length >= limit || depth > MAX_DEPTH) return;
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [] as Dirent[]);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) return;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(next, depth + 1);
      else if (entry.isFile() && entry.name !== 'SKILL.md') out.push(resolve(dir, next));
    }
  };
  await visit('', 0);
  return out;
}

export function skillTool(ctx: Pick<StrictToolContext, 'home' | 'skillsDir'>, fence: Fence, spill: Spill): Tool {
  return defineTool(
    {
      name: 'skill',
      kind: 'read',
      description: DESCRIPTION,
      schema,
      async run(params) {
        const skills = await listSkills(ctx, fence);
        const info = skills.find(skill => skill.name === params.name);
        if (!info) {
          throw new ToolError(
            `Skill "${params.name}" not found. Available skills: ${skills.map(skill => skill.name).join(', ') || 'none'}`,
          );
        }
        const dir = dirname(info.location);
        const files = await sampleFiles(dir, MAX_FILES);
        return [
          `<skill_content name="${info.name}">`,
          `# Skill: ${info.name}`,
          '',
          info.content.trim(),
          '',
          `Base directory for this skill: ${dir}`,
          'Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.',
          'Note: file list is sampled.',
          '',
          '<skill_files>',
          files.map(file => `<file>${file}</file>`).join('\n'),
          '</skill_files>',
          '</skill_content>',
        ].join('\n');
      },
    },
    spill,
  );
}
