import { describe, it } from 'bun:test';
import should from 'should';
import { PaneProcessInventory } from '../../../../daemon/adapters/moves/process-inventory.ts';
import { MovePreflight } from '../../../../daemon/lib/moves/preflight-service.ts';
import type { MovePane, ProcessProbePort } from '../../../../daemon/lib/moves/process-inventory-port.ts';
import type { RunnerPaneIdentity } from '../../../../contract/index.ts';
import { factsOfRecorded } from '../../../support/daemon/harness-facts.ts';

/**
 * WHAT A HARNESS KEEPS FOR ITSELF NEVER HOLDS A MOVE: the tools server above all, however it was started and whatever stands between
 * it and the pane. Each tree below is read as the daemon reads it (no project server list: the daemon reads none).
 */

const PANE = 100;

type Row = readonly [pid: number, ppid: number, command: string, fds?: readonly [stdin: string, stdout: string]];

const CLAUDE = 'claude --model some-model';
/** The lines the pane's own process was started with. */
const PANE_LINES = ['pipe:[9]', 'pipe:[8]'] as const;
/** What every harness here holds: the other ends of {@link PIPED} (one number, a pipe's two ends) and of {@link PAIRED}. */
const HARNESS_HOLDS = ['pipe:[1]', 'pipe:[2]', 'pipe:[7]', 'socket:[41]', 'socket:[43]'];
/** One of a pair of sockets each: the harness holds the next number. */
const PAIRED = ['socket:[40]', 'socket:[42]'] as const;
const PIPED = ['pipe:[1]', 'pipe:[2]'] as const;

/** Whether a process carries the mark Claude gives to each command it runs; `undefined`: that cannot be read. */
type Marked = (pid: number) => boolean | undefined;
const UNMARKED: Marked = () => false;

function probeOf(
  rows: readonly Row[],
  root: string,
  startedSecondsAgo: number,
  marked: Marked = UNMARKED,
): ProcessProbePort {
  return {
    processTable: async () => ({ kind: 'failed', reason: 'must not be asked' }),
    descendants: async () =>
      rows.map(([pid, ppid, command]) => ({
        pid,
        ppid,
        startedSecondsAgo,
        argv: command.replace(/\n/gu, '?'),
        command,
      })),
    workingDirectory: async () => undefined,
    stdinPath: async pid => (pid === PANE ? PANE_LINES : rows.find(row => row[0] === pid)?.[3])?.[0],
    stdoutPath: async pid => (pid === PANE ? PANE_LINES : rows.find(row => row[0] === pid)?.[3])?.[1],
    commandOf: async () => root,
    linesOf: async () => new Set(HARNESS_HOLDS),
    hasVariable: async (pid, name) => (name === 'CLAUDE_CODE_CHILD_SESSION' ? marked(pid) : undefined),
  };
}

/** `root` is what the pane itself runs: the harness, or the start script a Codex ferret's pane runs. */
async function look(
  rows: readonly Row[],
  harness: 'claude' | 'codex' = 'claude',
  root = harness === 'codex' ? 'sh /home/user/fy-pane.sh' : CLAUDE,
  seconds = 60,
  marked: Marked = UNMARKED,
) {
  const pane: MovePane = {
    identify: async () => ({ handle: '%3' as RunnerPaneIdentity['handle'], pid: PANE, processStart: '9' }),
    screen: async () => '',
  };
  const preflight = new MovePreflight(
    new PaneProcessInventory(probeOf(rows, root, seconds, marked), {
      binaryName: 'fy',
      toolsServerArguments: ['mcp', 'serve'],
      statuslineSubcommand: 'statusline',
      servers: { read: async () => [] },
    }),
    factsOfRecorded,
  );
  const report = await preflight.inspect({
    sessionId: 'session-1',
    harness,
    pane,
    status: 'running',
    turnState: 'your-turn',
    turn: 4,
    openTools: undefined,
  });
  return {
    goes: preflight.gate(report).proceed,
    waitsFor: preflight.visibleJobs(report).map(job => job.command),
    reasons: preflight
      .describe(report)
      .items.filter(item => item.blocks)
      .map(item => item.detail ?? item.title),
    list: preflight.summarize(report),
  };
}

/** The shell Claude runs one Bash call through, word for word. */
const claudeCall = (command: string): string =>
  `/usr/bin/zsh -c source /home/user/.claude/shell-snapshots/snapshot-zsh-1761700000-ab12cd.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-d9b0-cwd`;

const FREE = { goes: true, waitsFor: [], reasons: [] };

const APP_SERVER = '/opt/codex/bin/codex app-server --listen unix:///home/user/fy/app.sock';

describe('the tools server never holds a move', () => {
  const trees: ReadonlyArray<readonly [name: string, rows: readonly Row[], harness?: 'codex']> = [
    ['as a child of the pane', [[200, PANE, 'fy mcp serve', PIPED]]],
    [
      'with the fresh server it started after an update below it',
      [
        [200, PANE, 'fy mcp serve', PIPED],
        [201, 200, '/usr/bin/fy mcp serve', PIPED],
      ],
    ],
    [
      'by the name a package gives the wrapped program',
      [[200, PANE, '/nix/store/abc-ferretry/bin/.fy-wrapped mcp serve']],
    ],
    [
      'through the shell script a package puts before it',
      [[200, PANE, '/bin/bash -e /nix/store/abc-ferretry/bin/fy mcp serve']],
    ],
    ['through a runtime with flags of its own', [[200, PANE, 'bun --smol run /repo/packages/cli/bin/fy.ts mcp serve']]],
    [
      'below a harness that is started through a wrapper nobody knows',
      [
        [200, PANE, '/opt/tools/start-agent --profile work'],
        [201, 200, CLAUDE],
        [202, 201, 'fy mcp serve', PIPED],
      ],
    ],
    [
      'below the native program an agent’s own launcher starts',
      [
        [200, PANE, '/usr/lib/node_modules/opencode-ai/bin/.opencode acp', PIPED],
        [201, 200, 'fy mcp serve', PIPED],
      ],
    ],
    [
      'below a Codex app-server',
      [
        [200, PANE, APP_SERVER],
        [201, 200, 'fy mcp serve', PIPED],
      ],
      'codex',
    ],
    [
      'below a Codex app-server that a wrapper started',
      [
        [200, PANE, '/opt/tools/start-agent'],
        [201, 200, APP_SERVER],
        [202, 201, 'fy mcp serve', PIPED],
      ],
      'codex',
    ],
  ];
  for (const [name, rows, harness] of trees)
    it(`should never be a reason ${name}`, async () => {
      const seen = await look(rows, harness);
      const tools = (texts: readonly string[]) => texts.filter(text => text.includes('mcp serve'));
      should(tools(seen.reasons)).deepEqual([]);
      should(tools(seen.waitsFor)).deepEqual([]);
    });

  it('should let the move go when it is all there is', async () => {
    const seen = await look([[200, PANE, 'fy mcp serve', PIPED]]);
    should(seen).match(FREE);
  });

  it('should not stand in the list a refused move shows', async () => {
    const seen = await look([
      [200, PANE, 'fy mcp serve', PIPED],
      [201, PANE, claudeCall('git push')],
      [202, 201, 'git push'],
    ]);
    should(seen.goes).be.false();
    should(seen.list).containEql('git push');
    should(seen.list).not.containEql('mcp serve');
  });

  it('should not hold when the agent’s own shell started it: it keeps nothing', async () => {
    const seen = await look([
      [200, PANE, claudeCall('fy mcp serve')],
      [201, 200, 'fy mcp serve'],
    ]);
    should(seen).match(FREE);
  });

  it('should still hold for the harness the agent started itself, and not name that one’s tools server', async () => {
    const seen = await look([
      [200, PANE, claudeCall('claude -p work')],
      [201, 200, 'claude -p work'],
      [202, 201, 'fy mcp serve', PIPED],
    ]);
    should(seen.goes).be.false();
    should(seen.reasons.some(text => text.includes('mcp serve'))).be.false();
  });
});

describe('every other helper of the harness never holds a move', () => {
  // The text Claude Code runs after a turn: the words the claude-code plugin's `usageStatusLine` writes.
  const LINE = [
    "S='/home/user/usage-stamp'",
    'P=$(cat; printf x)',
    'P=${P%x}',
    'case "$P" in *rate_limits*)',
    'N=$(date +%s)',
    'if [ $((N-L)) -ge 30 ]; then',
    'echo "$N" >"$S" 2>/dev/null',
    "printf '%s' \"$P\" | FY_CREDENTIAL='work' '/usr/bin/fy' statusline",
    'exit $?',
    'fi;;',
    'esac',
    'exit 0',
  ].join('\n');
  const trees: ReadonlyArray<readonly [name: string, rows: readonly Row[], harness?: 'codex']> = [
    [
      'the status line, as it is written into every launch',
      [
        [200, PANE, `/bin/sh -c ${LINE}`, PIPED],
        [201, 200, '/usr/bin/fy statusline', PIPED],
      ],
    ],
    [
      'a tool server started through npx, and the program it starts',
      [
        [200, PANE, 'npm exec @acme/search-mcp@latest', PIPED],
        [201, 200, 'sh -c search-mcp'],
        [202, 201, 'node /home/user/.npm/_npx/1/node_modules/.bin/search-mcp'],
      ],
    ],
    [
      'the browser a tool server drives',
      [
        [200, PANE, 'node /opt/browser-mcp/index.js', PIPED],
        [201, 200, '/opt/google/chrome/chrome --headless --remote-debugging-port=0'],
      ],
    ],
    [
      'a tool server of a Codex app-server',
      [
        [200, PANE, APP_SERVER],
        [201, 200, 'npm exec @acme/search-mcp@latest', PIPED],
        [202, 201, 'node /home/user/.npm/_npx/1/node_modules/.bin/search-mcp'],
      ],
      'codex',
    ],
    [
      'a language server started by its script',
      [
        [
          200,
          PANE,
          '/nix/store/n/bin/node /nix/store/t/lib/node_modules/typescript-language-server/lib/cli.mjs --stdio',
          PIPED,
        ],
        [201, 200, '/nix/store/n/bin/node /nix/store/t/lib/node_modules/typescript/lib/tsserver.js'],
      ],
    ],
  ];
  for (const [name, rows, harness] of trees)
    it(`should not hold: ${name}`, async () => {
      should(await look(rows, harness)).match(FREE);
    });

  it('should take a program behind a person’s own launcher for the agent, not for work', async () => {
    const tree: readonly Row[] = [
      [200, PANE, 'bash /home/user/bin/my-codex app-server'],
      [201, 200, APP_SERVER],
      [202, 201, 'fy mcp serve', PIPED],
    ];
    should(await look(tree, 'codex')).match(FREE);
  });

  it('should never take a call of the agent’s for a launcher', async () => {
    const seen = await look(
      [
        [200, PANE, "bash -lc 'codex exec work && git push'"],
        [201, 200, 'codex exec work'],
      ],
      'codex',
    );
    should(seen.goes).be.false();
  });

  it('should not take the agent’s own commands for a helper’s when a launcher hands the agent its line', async () => {
    const seen = await look(
      [
        [200, PANE, '/usr/lib/agent/native acp', PANE_LINES],
        [201, 200, "bash -c 'git push'", ['/dev/null', 'pipe:[8]']],
      ],
      'claude',
      'node /usr/lib/agent/launcher.js acp',
    );
    should(seen.goes).be.false();
  });

  it('should not hold for a tool server that hears the harness over a pair of sockets', async () => {
    should(await look([[200, PANE, 'node /opt/search/index.js', PAIRED]])).match(FREE);
  });

  for (const [name, fds] of [
    ['the last program of a pipeline, that hears another program and answers the harness', ['pipe:[5]', 'pipe:[7]']],
    ['a job that hears the harness and writes to a server of its own', ['pipe:[1]', 'pipe:[6]']],
    ['a job that talks to a server of its own over a pair of sockets', ['socket:[60]', 'socket:[62]']],
    ['a job that writes to a file', ['pipe:[1]', '/home/user/log']],
  ] as const)
    it(`should hold for ${name}`, async () => {
      const seen = await look([[200, PANE, 'node /home/user/import-all.js', fds]]);
      should(seen.goes).be.false();
    });

  it('should hold for what the pane’s own shell is joined to: no harness is at the other end', async () => {
    const seen = await look([[200, PANE, 'node /home/user/import-all.js', PIPED]], 'codex');
    should(seen.goes).be.false();
  });

  it('should hold for a command that was given no input of its own: it stands on the agent’s line and answers elsewhere', async () => {
    const seen = await look([[200, PANE, 'node /home/user/import-all.js', [PANE_LINES[0], 'pipe:[5]']]]);
    should(seen.goes).be.false();
  });

  it('should hold below a harness whose way with a command nobody looked at: there two lines prove nothing', async () => {
    const program = 'node /home/user/import-all.js';
    // The very same child is a tool server below Claude.
    should(await look([[200, PANE, program, PIPED]])).match(FREE);
    for (const root of [
      '/usr/lib/node_modules/opencode-ai/bin/.opencode acp',
      'copilot --acp',
      '/opt/ferretry-harness',
    ])
      should((await look([[200, PANE, program, PIPED]], 'claude', root)).goes).be.false(root);
    // Also where a launcher hands that harness its lines.
    const behind: readonly Row[] = [
      [200, PANE, '/opt/opencode/native acp', PANE_LINES],
      [201, 200, program, PIPED],
    ];
    should((await look(behind, 'claude', 'node /opt/opencode/launcher.js acp')).goes).be.false();
  });

  for (const command of ['terraform apply -auto-approve', 'git push origin main', "bash -c 'npm publish'"])
    it(`should hold for ${command}, which a tool server runs for the ferret`, async () => {
      const seen = await look([
        [200, PANE, 'node /opt/run-commands-mcp/index.js', PIPED],
        [201, 200, command],
      ]);
      should(seen.goes).be.false();
      should(seen.reasons.join('\n')).containEql(command.split("'")[1] ?? command);
      should(seen.reasons.join('\n')).not.containEql('run-commands-mcp');
    });

  // Nobody knows these commands, and a call that has come back can leave its work going on behind the server.
  for (const [name, server] of [
    ['a tool server', 'node /opt/run-commands-mcp/index.js'],
    ['the tools server', 'fy mcp serve'],
  ] as const)
    for (const [shape, command, below] of [
      ['a shell that stays', './release.sh', ["/bin/sh -c './release.sh'", '/bin/sh ./release.sh']],
      ['a shell that gave its place to the script', './release.sh', ['/bin/sh ./release.sh']],
      ['a shell that stays', 'python import-all.py', ["/bin/sh -c 'python import-all.py'", 'python import-all.py']],
      ['a shell it keeps open', 'python import-all.py', ['bash --norc', 'python import-all.py']],
    ] as const)
      it(`should hold for ${command}, which ${name} runs through ${shape}`, async () => {
        const seen = await look([
          [200, PANE, server, PIPED],
          ...below.map((argv, at): Row => [201 + at, 200 + at, argv]),
        ]);
        should(seen.goes).be.false();
        should(seen.reasons.join('\n')).containEql(command);
        should(seen.reasons.join('\n')).not.containEql(server);
      });

  it('should not hold for a shell a tool server keeps open and runs nothing in', async () => {
    const tree: readonly Row[] = [
      [200, PANE, 'node /opt/run-commands-mcp/index.js', PIPED],
      [201, 200, 'bash --norc'],
    ];
    should(await look(tree)).match(FREE);
  });

  it('should not hold for the fresh tools server below an old one, when a package puts a script before it', async () => {
    const tree: readonly Row[] = [
      [200, PANE, 'fy mcp serve', PIPED],
      [201, 200, '/bin/bash -e /nix/store/abc-ferretry/bin/fy mcp serve'],
    ];
    should(await look(tree)).match(FREE);
  });

  it('cannot tell a program with no shell to be seen from the server’s own helper: the declared limit of this rule', async () => {
    const tree: readonly Row[] = [
      [200, PANE, 'node /opt/run-commands-mcp/index.js', PIPED],
      [201, 200, 'python import-all.py'],
    ];
    should(await look(tree)).match(FREE);
  });

  for (const [name, starter] of [
    ['npm', 'npm exec @acme/search-mcp@latest'],
    ['npm by its script', 'node /usr/lib/node_modules/npm/bin/npx-cli.js -y @acme/search-mcp'],
    ['pnpm', 'node /usr/bin/pnpm --silent dlx @acme/search-mcp'],
    ['yarn', 'node /usr/bin/yarn.js dlx @acme/search-mcp'],
    ['bun', 'bun x @acme/search-mcp'],
  ] as const)
    it(`should not hold for the shell a package starter opens for the server itself: ${name}`, async () => {
      const tree: readonly Row[] = [
        [200, PANE, starter, PIPED],
        [201, 200, 'sh -c search-mcp'],
        // The file a package manager writes for a program is itself a script of the shell.
        [202, 201, '/bin/sh /home/user/.cache/dlx/1/node_modules/.bin/search-mcp'],
        [203, 202, 'node /home/user/.cache/dlx/1/node_modules/search-mcp/index.js'],
      ];
      should(await look(tree)).match(FREE);
      // What the started server then runs through a shell of its own is work again.
      const works = await look([...tree, [204, 203, '/bin/sh ./release.sh']]);
      should(works.goes).be.false();
      should(works.reasons.join('\n')).containEql('./release.sh');
    });

  it('should hold for the shell of a package manager that was given a script to run, not a package', async () => {
    for (const manager of ['node /usr/bin/pnpm run release', 'npm run release', 'npm'])
      should(
        (
          await look([
            [200, PANE, 'node /opt/run-commands-mcp/index.js', PIPED],
            [201, 200, manager],
            [202, 201, 'sh -c ./release.sh'],
          ])
        ).goes,
      ).be.false(manager);
  });

  it('should hold for a command of Claude’s that has both lines, however long it runs: it carries the mark of a command', async () => {
    const monitor: readonly Row[] = [[200, PANE, 'node /home/user/import-all.js', PAIRED]];
    for (const seconds of [60, 601]) {
      should((await look(monitor, 'claude', CLAUDE, seconds, () => true)).goes).be.false('marked');
      should((await look(monitor, 'claude', CLAUDE, seconds, () => undefined)).goes).be.false('not readable');
      should(await look(monitor, 'claude', CLAUDE, seconds)).match(FREE);
    }
  });

  it('should not ask for Claude’s mark below Codex, which gives none', async () => {
    const tree: readonly Row[] = [
      [200, PANE, APP_SERVER],
      [201, 200, 'node /opt/search/index.js', PIPED],
    ];
    should(await look(tree, 'codex', undefined, 60, () => undefined)).match(FREE);
  });

  it('should hold for a shell that was handed a command, whatever its lines are', async () => {
    const seen = await look([[200, PANE, "sh -c './release.sh'", PIPED]], 'claude', CLAUDE, 900);
    should(seen.goes).be.false();
  });

  it('should hold for a hook that is still at work, and not for a server that has run far longer than a hook may', async () => {
    const hook = await look([[200, PANE, 'git commit -m kept', PIPED]], 'claude', CLAUDE, 5);
    const server = await look([[200, PANE, 'docker run -i --rm acme/search-mcp', PIPED]], 'claude', CLAUDE, 601);
    should(hook.goes).be.false();
    should(server).match(FREE);
  });

  it('should still hold for a command whose shell gave its place away: it hears nothing and writes to a file', async () => {
    const seen = await look([[200, PANE, 'bash /home/user/release.sh', ['/dev/null', '/tmp/claude/tasks/b1.output']]]);
    should(seen.goes).be.false();
    // And it is known for the ferret's own job, which the Warden may stop.
    should(seen.waitsFor).deepEqual(['bash /home/user/release.sh']);
  });

  it('should still hold for a Codex command whose shell gave its place away', async () => {
    const seen = await look(
      [
        [200, PANE, APP_SERVER],
        [201, 200, 'git push origin main', ['/dev/null', 'pipe:[7]']],
      ],
      'codex',
    );
    should(seen.goes).be.false();
    should(seen.waitsFor).deepEqual(['git push origin main']);
  });
});
