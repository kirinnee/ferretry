// Old against new pre-push launcher: one small branch and two branches. Made-up home; nothing of anybody's files.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const N = Number(process.env.BENCH_N ?? 200);
const nix = readFileSync('nix/git-hooks.nix', 'utf8');
const block = (/prePushRefs = ''\n([\s\S]*?)\n {2}'';/u.exec(nix)?.[1] ?? '')
  .replaceAll("''${", '${')
  .replaceAll('${configPath}', '.pre-commit-config.yaml');
if (block === '') throw new Error('the launcher block was not found');

const root = mkdtempSync(join(tmpdir(), 'bench-launcher-'));
const home = join(root, 'home');
const repo = join(root, 'repo');
const bare = join(root, 'remote.git');
mkdirSync(join(home, '.claude'), { recursive: true });
writeFileSync(join(home, '.claude/CLAUDE.md'), 'a perfectly private sentence that only lives in my own instructions file\n');
const env = {
  PATH: process.env.PATH ?? '',
  HOME: home,
  PRE_COMMIT_HOME: join(root, 'pc-home'),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const run = (cwd: string, ...cmd: string[]): string => {
  const done = Bun.spawnSync(cmd, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  if (done.exitCode !== 0) throw new Error(`${cmd.join(' ')}: ${done.stderr.toString()}`);
  return done.stdout.toString().trim();
};
run(root, 'git', 'init', '-q', '--bare', bare);
mkdirSync(join(repo, 'scripts/validate'), { recursive: true });
run(root, 'git', 'init', '-q', '-b', 'main', repo);
for (const file of ['no-home-content.sh', 'no-home-content.ts'])
  writeFileSync(join(repo, 'scripts/validate', file), readFileSync(join('scripts/validate', file)));
chmodSync(join(repo, 'scripts/validate/no-home-content.sh'), 0o755);
writeFileSync(
  join(repo, '.pre-commit-config.yaml'),
  [
    'repos:',
    '  - repo: local',
    '    hooks:',
    '      - id: home-content',
    '        name: home content',
    `        entry: ${process.execPath} ${join(repo, 'scripts/validate/no-home-content.ts')} --pre-push-env`,
    '        language: system',
    '        stages: [pre-push]',
    '        always_run: true',
    '        pass_filenames: false',
    '',
  ].join('\n'),
);
run(repo, 'git', 'remote', 'add', 'origin', bare);
run(repo, 'git', 'add', '-A');
run(repo, 'git', 'commit', '-q', '-m', 'base');
run(repo, 'git', 'push', '-q', 'origin', 'main');
run(repo, 'pre-commit', 'install', '--hook-type', 'pre-push');
const hooks = join(repo, '.git/hooks');
const old = `#!/usr/bin/env bash\nferretry_hooks_dir=${hooks}\nferretry_pre_commit="$(command -v pre-commit)"\nexec "\${ferretry_pre_commit}" hook-impl --config=.pre-commit-config.yaml --hook-type=pre-push --hook-dir "\${ferretry_hooks_dir}" -- "$@"\n`;
const fresh = `#!/usr/bin/env bash\nferretry_hooks_dir=${hooks}\nferretry_pre_commit="$(command -v pre-commit)"\n${block}\n`;
const install = (text: string): void => {
  writeFileSync(join(hooks, 'pre-push'), text);
  chmodSync(join(hooks, 'pre-push'), 0o755);
};
const tree = run(repo, 'git', 'rev-parse', 'HEAD^{tree}');
const head = run(repo, 'git', 'rev-parse', 'HEAD');
let counter = 0;
const newCommit = (): string => run(repo, 'git', 'commit-tree', tree, '-p', head, '-m', `bench ${counter++}`);

const stat = (ms: number[]): string => {
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  return `median ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, mean ${mean.toFixed(1)} ms (n=${ms.length})`;
};

// 1. the whole `git push` through the real pre-commit
for (const [name, text] of [['old launcher', old], ['new launcher', fresh]] as const) {
  install(text);
  for (const refs of [1, 2]) {
    const times: number[] = [];
    let failed = 0;
    for (let i = 0; i < N; i += 1) {
      const specs: string[] = [];
      for (let r = 0; r < refs; r += 1) specs.push(`${newCommit()}:refs/heads/b-${name[0]}-${refs}-${i}-${r}`);
      const started = performance.now();
      const done = Bun.spawnSync(['git', 'push', '-q', 'origin', ...specs], { cwd: repo, env, stdout: 'pipe', stderr: 'pipe' });
      times.push(performance.now() - started);
      if (done.exitCode !== 0) failed += 1;
    }
    console.log(`PUSH ${name}, ${refs} ref(s): ${stat(times)}${failed > 0 ? `, ${failed} FAILED` : ''}`);
  }
}

// 2. the launcher alone, with a stand-in for pre-commit and for the guard (what the launcher itself adds)
const bin = join(root, 'bin');
mkdirSync(bin);
for (const [file, body] of [['pre-commit', 'cat >/dev/null'], ['guard', 'cat >/dev/null']] as const) {
  writeFileSync(join(bin, file), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, file), 0o755);
}
mkdirSync(join(root, 'stubrepo/scripts/validate'), { recursive: true });
run(root, 'git', 'init', '-q', join(root, 'stubrepo'));
writeFileSync(join(root, 'stubrepo/scripts/validate/no-home-content.sh'), '#!/usr/bin/env bash\ncat >/dev/null\n');
chmodSync(join(root, 'stubrepo/scripts/validate/no-home-content.sh'), 0o755);
const ref = (n: number): string => `refs/heads/x${n} ${'1'.repeat(40)} refs/heads/x${n} ${'0'.repeat(40)}\n`;
for (const [name, head2] of [['old launcher', `exec ${join(bin, 'pre-commit')} hook-impl -- "$@"`], ['new launcher', `${block}`]] as const) {
  const text = `#!/usr/bin/env bash\nferretry_hooks_dir=${hooks}\nferretry_pre_commit=${join(bin, 'pre-commit')}\n${head2}\n`;
  writeFileSync(join(root, 'launcher.sh'), text);
  for (const refs of [1, 2]) {
    const input = Array.from({ length: refs }, (_, n) => ref(n)).join('');
    const times: number[] = [];
    for (let i = 0; i < N; i += 1) {
      const started = performance.now();
      Bun.spawnSync(['bash', join(root, 'launcher.sh'), 'origin', 'u'], { cwd: join(root, 'stubrepo'), env, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' });
      times.push(performance.now() - started);
    }
    console.log(`LAUNCHER ALONE (stand-ins) ${name}, ${refs} ref(s): ${stat(times)}`);
  }
}
