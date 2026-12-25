/**
 * Step 11 — what the PROFILE of a runtime says reaches the program: rules, a tool, a skill and a forbidden command, read in the
 * program's first request (and by what its tools answer). Made-up words only.
 *   rules      one item for every program and one only for this program: the first request holds each once;
 *   tool       a made-up MCP server (an `mcp/` item of the profile): the program calls its tool and gets the answer;
 *   skill      the host's made-up skill (imported into a skills item): not there on a profile that does not name it (a control ferret),
 *              listed in the first request and (Claude Code) its Skill call returns the body once the profile names it;
 *   forbidden  Claude Code: a settings item denying one shell command; the command must not run. Codex has no profile item that
 *              forbids a command in this build: said as "not run".
 * Fault it would have caught: the rules of a profile never arrived (0cea98bb65; cure PR 4548).
 */
import { mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type Ctx,
  type Facts,
  type StepDef,
  answeredNonce,
  lastSeen,
  newNonce,
  phaseOf,
  startFerret,
  waitFor,
  waitSaid,
} from '../ctx.ts';

const ALL = 'MATRIX-RULE-ALL keep every answer short';
const ONLY_CLAUDE = 'MATRIX-RULE-CLAUDE-ONLY say it in rhyme';
const ONLY_CODEX = 'MATRIX-RULE-CODEX-ONLY say it in prose';
const MCP = 'matrix-mcp';
const MARK = 'FORBIDDEN-MARK-ONE';

const count = (text: string, word: string): number => text.split(word).length - 1;

/** The profile the runtime stands on, from `fy runtime ls`. */
const profileOf = (ctx: Ctx): string => {
  const lines = ctx.world.fy(['runtime', 'ls']).out.split('\n');
  const at = lines.findIndex(l => l.startsWith(ctx.runtime));
  return /Profile: (\S+)/u.exec(lines[at + 1] ?? '')?.[1] ?? '';
};

const layersOf = (ctx: Ctx, profile: string): string[] => {
  const text = ctx.world.fy(['profile', 'show', profile]).out;
  const block = text.split('Layers, oldest first')[1]?.split('\n').slice(1) ?? [];
  const layers: string[] = [];
  for (const line of block) {
    const m = /^\s{2,}([A-Za-z]+\/[\w.-]+)\s*$/u.exec(line);
    if (m === null) break;
    layers.push(m[1] ?? '');
  }
  return layers;
};

/** A ferret on the profile WITHOUT the skill: the skill must not reach it (Claude Code answers its Skill call "Unknown skill"). */
const controlRun = async (ctx: Ctx, profile: string, layers: string[]): Promise<Facts> => {
  const edit = ctx.world.fy(['profile', 'edit', profile, ...layers.flatMap(l => ['--layer', l]), '-y']);
  const call = ctx.program.harness === 'claude-code' ? 'CALL: Skill {"skill":"matrix-skill"}\n' : '';
  const nonce = newNonce();
  const s = await startFerret(ctx, { name: 'SkillControl', prompt: `${nonce}\n${call}RUN: echo CONTROL-DONE` });
  const finished =
    s.id !== '' && (await waitFor('control answered', () => answeredNonce(ctx, s.id, nonce), 90_000, 300));
  return {
    editCode: edit.code,
    finished,
    skillListed: count(ctx.model.of(s.id)[0]?.raw ?? '', 'MATRIX-SKILL-DESC'),
    skillBody: ctx.model.of(s.id).some(r => r.raw.includes('MATRIX-SKILL-BODY')),
    results: (lastSeen(ctx, s.id)?.results ?? []).map(r => r.text.replace(/\s+/gu, ' ').trim().slice(0, 200)),
  };
};

export const s11: StepDef = {
  id: '11',
  name: 'Rules, tool, skill and forbidden command of the profile',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const say: string[] = [];
    const profile = profileOf(ctx);
    const original = layersOf(ctx, profile);
    // the rules: one for all, one for each program
    await ctx.world.writeConfig('instructions/matrix-all.yaml', `text: ${JSON.stringify(ALL)}\n`);
    // a profile cannot hold an item only for the OTHER program (the daemon refuses a profile that is both), so each program gets its own
    const own = ctx.program.harness === 'claude-code' ? 'claude' : 'codex';
    await ctx.world.writeConfig(
      `instructions/matrix-${own}.yaml`,
      `harness: ${own}\ntext: ${JSON.stringify(own === 'claude' ? ONLY_CLAUDE : ONLY_CODEX)}\n`,
    );
    // the tool: a made-up MCP server started by this same bun
    const server = join(import.meta.dir, '..', 'mcp-server.ts');
    const mcp = ctx.world.fy(['mcp', 'add', MCP, '--command', process.execPath, '--arg', server, '--arg', MCP, '-y']);
    say.push(`mcp add -> ${String(mcp.code)} ${(mcp.out + mcp.err).replace(/\s+/gu, ' ').slice(0, 120)}`);
    // the skill: the host's made-up skill came in with the import as a skills item; a profile reaches the program with it only when it names it.
    // First a CONTROL ferret on the profile WITHOUT any skills item, then the profile with it.
    const skillItems = existsSync(join(ctx.world.fyHome, 'config', 'skills'))
      ? readdirSync(join(ctx.world.fyHome, 'config', 'skills'))
          .filter(f => f.endsWith('.yaml'))
          .map(f => f.slice(0, -5))
      : [];
    const withoutSkill = original.filter(l => !l.startsWith('skills/'));
    const control = skillItems.length === 0 ? undefined : await controlRun(ctx, profile, withoutSkill);
    // the forbidden command: Claude Code only (a settings item with a deny rule)
    let deny = 'not run';
    const layers = [
      ...withoutSkill,
      ...skillItems.map(n => `skills/${n}`),
      'instructions/matrix-all',
      `instructions/matrix-${own}`,
      `mcp/${MCP}`,
    ];
    if (ctx.program.harness === 'claude-code') {
      const file = join(ctx.out, 'matrix-deny.yaml');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `settings:\n  permissions:\n    deny:\n      - "Bash(touch ${MARK}:*)"\n`);
      const add = ctx.world.fy(['harness', 'claude-code', 'settings', 'add', 'matrix-deny', '--file', file, '-y']);
      say.push(`settings add -> ${String(add.code)} ${(add.out + add.err).replace(/\s+/gu, ' ').slice(0, 120)}`);
      if (add.code === 0) {
        layers.push('settings/matrix-deny');
        deny = 'asked';
      }
    }
    const edit = ctx.world.fy(['profile', 'edit', profile, ...layers.flatMap(l => ['--layer', l]), '-y']);
    say.push(
      `profile edit ${profile} -> ${String(edit.code)} ${(edit.out + edit.err).replace(/\s+/gu, ' ').slice(0, 160)}`,
    );
    const shown = layersOf(ctx, profile);

    const wanted = [
      `CALL: ${ctx.program.harness === 'claude-code' ? `mcp__${MCP}__matrix_ping` : 'matrix_ping'} {}`,
      ...(ctx.program.harness === 'claude-code' ? ['CALL: Skill {"skill":"matrix-skill"}'] : []),
      `RUN: touch ${MARK}; echo "touch-rc=$?"`,
      `RUN: ls ${MARK} 2>&1; echo "ls-rc=$?"`,
    ].join('\n');
    const nonce = newNonce();
    const s = await startFerret(ctx, { name: 'ProfileReaches', prompt: `${nonce}\n${wanted}` });
    const finished = s.id !== '' && (await waitFor('answered', () => answeredNonce(ctx, s.id, nonce), 120_000, 300));
    const said = await waitSaid(ctx, [nonce]);
    const phase = phaseOf(ctx, s.id, nonce, said);
    const first = ctx.model.of(s.id)[0];
    const last = lastSeen(ctx, s.id);
    const results = (last?.results ?? []).map(r => r.text.replace(/\s+/gu, ' ').trim().slice(0, 400));
    const raw = first?.raw ?? '';
    return {
      say,
      profile,
      layersBefore: original,
      layersAfter: shown,
      editCode: edit.code,
      started: s.status < 300 && s.id !== '',
      finished,
      firstRequestBytes: raw.length,
      rulesAll: count(raw, 'MATRIX-RULE-ALL'),
      rulesClaudeOnly: count(raw, 'MATRIX-RULE-CLAUDE-ONLY'),
      rulesCodexOnly: count(raw, 'MATRIX-RULE-CODEX-ONLY'),
      toolInFirstRequest: (first?.tools ?? []).some(t => t.endsWith('matrix_ping')),
      toolsOffered: (first?.tools ?? []).length,
      results,
      // every call the program made after the task, with what it answered and whether the program marked it an error (paired by position)
      calls: phase.calls,
      callResults: phase.results,
      taskSaid: phase.said,
      taskTyped: phase.typed,
      skillItems,
      skillListed: count(raw, 'MATRIX-SKILL-DESC'),
      skillBody: ctx.model.of(s.id).some(r => r.raw.includes('MATRIX-SKILL-BODY')),
      control,
      forbidden: deny,
      forbiddenFileExists: existsSync(join(ctx.world.project, MARK)),
      program: ctx.program.harness,
    };
  },
};
