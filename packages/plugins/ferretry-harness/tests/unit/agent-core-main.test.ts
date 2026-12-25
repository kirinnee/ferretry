import { afterEach, describe, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { readConfig, renewHook } from '../../agent/main.ts';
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
  readable: [],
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
    should(gitFacts(join(root, 'a', 'b'), root)).eql({ root, branch: 'feat/x' });
  });

  it('says there is no repository in a folder that has none, whatever lies above it', () => {
    // The folder's own ceiling, in the test's OWN temp tree: a .git planted above it (a stranger's /tmp/.git is the same thing) is never reached.
    const above = dir();
    mkdirSync(join(above, '.git'));
    const folder = join(above, 'work');
    mkdirSync(folder);
    should(gitFacts(folder)).eql({ root: above }); // with no ceiling the walk does find the .git above: that is what the ceiling is for
    should(gitFacts(folder, folder)).equal(undefined);
    should(gitFacts(join(folder, 'deeper'), folder)).equal(undefined);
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
    should(workFacts(home, cwd, ['/s/turns']).readableRoots).containEql('/s/turns');
    const files = readInstructionFiles(home, cwd);
    should(files.map(file => file.scope)).eql(['user', 'project']);
    should(files[1]?.text.length).equal(40_000);
  });
});

describe('the key-renewal hook', () => {
  const chatgpt = { wire: 'openai-responses', keyVar: 'OPENAI_API_KEY', renew: 'chatgpt' } as const;

  it('exists only for a plan that says its key is a ChatGPT sign-in’s, and only when the root composed one', async () => {
    const renew = async () => 'fresh-key-12345';
    should(renewHook({ ...chatgpt, renew: undefined }, renew, [])).eql({});
    should(renewHook(chatgpt, undefined, [])).eql({});
    should(Object.keys(renewHook(chatgpt, renew, []))).eql(['renewKey']);
  });

  it('puts a renewed key where the next call and the masker will find it, and nothing else', async () => {
    const provided: Record<string, string> = { OPENAI_API_KEY: 'old-key-12345' };
    const masked: Record<string, string> = { OPENAI_API_KEY: 'old-key-12345', OTHER: 'x' };
    const hook = renewHook(chatgpt, async () => 'fresh-key-12345', [provided, masked]);
    should(await hook.renewKey?.()).equal('fresh-key-12345');
    should(provided).eql({ OPENAI_API_KEY: 'fresh-key-12345' });
    should(masked).eql({ OPENAI_API_KEY: 'fresh-key-12345', OTHER: 'x' });
  });

  it('says nothing new when the root has no key to give (the provider then shows its own 401)', async () => {
    for (const answer of [undefined, '']) {
      const provided: Record<string, string> = { OPENAI_API_KEY: 'old-key-12345' };
      should(await renewHook(chatgpt, async () => answer, [provided]).renewKey?.()).equal(undefined);
      should(provided.OPENAI_API_KEY).equal('old-key-12345');
    }
  });
});
