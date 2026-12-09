import { afterEach, describe, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { readConfig } from '../../agent/main.ts';
import { gitFacts, readInstructionFiles, workFacts } from '../../agent/core/work-facts.ts';

const dirs: string[] = [];
const dir = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'fyh-main-'));
  dirs.push(made);
  return made;
};
afterEach(() => {
  for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true });
});

const plan = { wire: 'anthropic-messages', keyVar: 'ANTHROPIC_API_KEY' };
const launch = (home: string, vars: Record<string, string> = {}) => ({
  mode: 'strict' as const,
  home,
  vars: { FY_AGENT_MODE: 'strict', FY_AGENT_HOME: home, ...vars },
});

describe('the launch settings', () => {
  it('reads the plan the daemon wrote and the optional limits', () => {
    const home = dir();
    writeFileSync(join(home, 'provider-plan.json'), JSON.stringify(plan));
    const config = readConfig(launch(home, { FY_AGENT_MAX_STEPS: '7', FY_AGENT_COMPACT_AT: '50000' }));
    should(config).containEql({ maxSteps: 7, compactAt: 50000 });
  });

  it('says in one sentence what is wrong, never the value', () => {
    const home = dir();
    should(readConfig(launch(home))).equal('provider-plan.json is missing or is not JSON.');
    writeFileSync(
      join(home, 'provider-plan.json'),
      JSON.stringify({ wire: 'carrier-pigeon', keyVar: 'SECRET_VALUE_123' }),
    );
    should(readConfig(launch(home))).equal('provider-plan.json is not a valid provider plan.');
    writeFileSync(join(home, 'provider-plan.json'), JSON.stringify(plan));
    should(readConfig(launch(home, { FY_AGENT_MAX_STEPS: '0' }))).equal(
      'FY_AGENT_MAX_STEPS must be a whole number from 1 to 10000.',
    );
    should(readConfig(launch(home, { FY_AGENT_MAX_COST_USD: '-1' }))).equal(
      'FY_AGENT_MAX_COST_USD must be a number above 0.',
    );
  });
});

describe('what the prompt says about a work folder', () => {
  it('finds the git branch from a folder below the repository', () => {
    const root = dir();
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feat/x\n');
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    should(gitFacts(join(root, 'a', 'b'))).eql({ root, branch: 'feat/x' });
    should(gitFacts(dir())).equal(undefined);
  });

  it('lists skills and reads bounded instruction files, user first', () => {
    const home = dir();
    const cwd = dir();
    mkdirSync(join(home, 'skills', 'review'), { recursive: true });
    writeFileSync(
      join(home, 'skills', 'review', 'SKILL.md'),
      '---\nname: review\ndescription: "Reviews a diff"\n---\nbody',
    );
    writeFileSync(join(home, 'AGENTS.md'), 'user rules');
    writeFileSync(join(cwd, 'CLAUDE.md'), 'x'.repeat(50_000));
    const facts = workFacts(home, cwd);
    should(facts.skills).eql([
      { name: 'review', description: 'Reviews a diff', path: join(home, 'skills', 'review', 'SKILL.md') },
    ]);
    should(facts.readableRoots).containEql(home);
    const files = readInstructionFiles(home, cwd);
    should(files.map(file => file.scope)).eql(['user', 'project']);
    should(files[1]?.text.length).equal(40_000);
  });
});
