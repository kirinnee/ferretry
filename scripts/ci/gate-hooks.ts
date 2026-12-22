import { readFileSync } from 'node:fs';

// Discover hooks from the generated configuration rather than maintaining a second hook inventory.
const config = Bun.YAML.parse(readFileSync('.pre-commit-config.yaml', 'utf8')) as {
  repos: { hooks: { id: string; stages?: string[] }[] }[];
};
const deferred = new Set(['a-deadcode', 'a-deadcode-production']);
// THE HOOKS THAT RUN ALONE. `tsc` over this workspace peaks at 10-11 GB cold (3-6 GB incremental), and beside the Nix build and four other hooks
// on an 8x16 it was OOM-killed twice (train 16 and 17: "Killed", exit 137). It is its own Static part, run after the pool by itself.
const alone = new Set(['typecheck']);
const mode = Bun.argv[2];
if (mode !== 'quick' && mode !== 'full' && mode !== 'alone') throw new Error('usage: gate-hooks.ts quick|full|alone');
for (const repo of config.repos) {
  for (const hook of repo.hooks) {
    if (hook.id === 'treefmt' || (hook.stages !== undefined && !hook.stages.includes('pre-commit'))) continue;
    if (mode === 'alone') {
      if (alone.has(hook.id)) console.log(hook.id);
    } else if (!alone.has(hook.id) && deferred.has(hook.id) === (mode === 'full')) console.log(hook.id);
  }
}
