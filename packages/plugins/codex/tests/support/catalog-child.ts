import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { stat } from 'node:fs/promises';

/** What a fake `codex app-server` was started with. */
export interface Started {
  readonly program: string;
  readonly cwd: string | undefined;
  /** Whether the folder was a directory at the instant the child was started. */
  readonly cwdExisted: Promise<boolean>;
  readonly env: Readonly<Record<string, string>> | undefined;
  /** How many times the child was told to stop. */
  kills: number;
}

const GPT_6_SOL = {
  model: 'gpt-6-sol',
  displayName: 'GPT-6-Sol',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
  serviceTiers: [{ id: 'priority', name: 'Fast' }],
  defaultReasoningEffort: 'medium',
};

/** The hooks of the child's own `-c hooks=` flag as Codex lists them: a place with a trust entry is trusted. */
function hooksOf(args: readonly string[]): readonly unknown[] {
  const { hooks } = Bun.TOML.parse(args.find(word => word.startsWith('hooks=')) ?? 'hooks={}') as {
    hooks: Record<string, { hooks: { command: string }[] }[]> & { state: Record<string, unknown> };
  };
  const labels = {
    Stop: 'stop',
    PermissionRequest: 'permission_request',
    PreCompact: 'pre_compact',
    PostCompact: 'post_compact',
    UserPromptSubmit: 'user_prompt_submit',
    PreToolUse: 'pre_tool_use',
  };
  return Object.entries(labels).flatMap(([event, label]) =>
    (hooks[event] ?? []).map((group, at) => {
      const key = `/<session-flags>/config.toml:${label}:${String(at)}:0`;
      const trustStatus = key in hooks.state ? 'trusted' : 'untrusted';
      return { key, command: group.hooks[0]?.command, enabled: true, trustStatus };
    }),
  );
}

/**
 * A spawn port whose child speaks just enough of the app-server handshake, noting where and how it was started.
 * `answers: false` makes a child that never answers (a hung read), so only the deadline or an abort ends it.
 * `stderr` is what the child writes to its error stream; `exitsAtOnce` closes its output without a catalog (it died).
 */
export function catalogSpawn(
  started: Started[],
  options: { readonly answers?: boolean; readonly stderr?: string; readonly exitsAtOnce?: boolean } = {},
): SpawnPort {
  const encoder = new TextEncoder();
  const answers = options.answers ?? true;
  return {
    run: async () => {
      throw new Error('not used');
    },
    runBytes: async () => {
      throw new Error('not used');
    },
    start: (program: string, args: readonly string[], spawnOptions?: SpawnOptions): ChildHandle => {
      const cwd = typeof spawnOptions?.cwd === 'string' ? spawnOptions.cwd : undefined;
      // Asked at the instant of the start: a child started in a folder that is not there does not start at all.
      const cwdExisted =
        cwd === undefined
          ? Promise.resolve(false)
          : stat(cwd).then(
              found => found.isDirectory(),
              () => false,
            );
      const record: Started = { program, cwd, cwdExisted, env: spawnOptions?.env as Started['env'], kills: 0 };
      started.push(record);
      let push: (line: string) => void = () => undefined;
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          push = line => controller.enqueue(encoder.encode(`${line}\n`));
          if (options.exitsAtOnce === true) controller.close();
        },
      });
      return {
        pid: 1,
        stdout,
        stderr: new ReadableStream<Uint8Array>({
          start: controller => {
            if (options.stderr !== undefined) controller.enqueue(encoder.encode(`${options.stderr}\n`));
            controller.close();
          },
        }),
        write: chunk => {
          if (!answers) return;
          const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
          if (text.includes('"initialize"')) push(JSON.stringify({ id: 1, result: {} }));
          if (text.includes('"model/list"')) push(JSON.stringify({ id: 2, result: { data: [GPT_6_SOL] } }));
          if (text.includes('"hooks/list"'))
            push(JSON.stringify({ id: 2, result: { data: [{ hooks: hooksOf(args) }] } }));
        },
        kill: () => {
          record.kills += 1;
        },
        pipes: [],
        closePipes: () => undefined,
        exited: Promise.resolve(0),
      };
    },
  };
}
