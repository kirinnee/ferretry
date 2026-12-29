/** Real Codex, the actual launch overlay and trust records, a loopback model and a disposable daemon. */
import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchWorld, until } from '../support/launch-world.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const PROMPT = 'HAND_OVER_PROOF';
const REMINDER = 'Triage this wish before work.';
const REASON = 'Triage the task before handing work over.';
const COMMAND = 'git -c user.name=Synthetic -c user.email=synthetic@example.test commit -qm proof';
const git = async (folder: string, ...args: string[]) => {
  const child = Bun.spawn(['git', '-C', folder, ...args], { stdout: 'ignore', stderr: 'ignore' });
  return await child.exited;
};

describe('task hooks in a real Codex launch', () => {
  for (const away of [false, true])
    test.skipIf(skipSit)(
      away
        ? 'a daemon that is away allows the commit'
        : 'a separate reminder and refusal reach the model, and no commit happens',
      async () => {
        if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the real program');
        const world = launchWorld({
          binary,
          channel: 'typed',
          signalHooksTrusted: () => true,
          modelCommand: COMMAND,
          taskHooks: { prompt: REMINDER, deny: REASON },
        });
        try {
          expect(await git(world.work, 'init', '-q')).toBe(0);
          await writeFile(join(world.work, 'proof.txt'), 'synthetic\n');
          expect(await git(world.work, 'add', 'proof.txt')).toBe(0);
          if (away) world.daemonAway();
          expect(await world.start()).toBe(true);
          await until('the composer', () => world.pane().includes('? for shortcuts'), world.pane);
          await Bun.sleep(2_000);
          expect(world.pane()).not.toContain('need review');
          await world.type(PROMPT);
          await until(
            'the model received the shell result',
            () => world.asked.some(body => body.includes('call-task')),
            world.pane,
          );
          expect((await git(world.work, 'rev-parse', '--verify', 'HEAD')) === 0).toBe(away);
          if (!away) {
            expect(world.taskAsks).toEqual([{ event: 'prompt' }, { event: 'hand-over' }]);
            expect(world.asked[0]).toContain(REMINDER);
            expect(world.asked.at(-1)).toContain(REASON);
            const input =
              (JSON.parse(world.asked[0] ?? '{}') as { input?: { role?: string; content?: unknown }[] }).input ?? [];
            const person = input.filter(each => each.role === 'user').map(each => JSON.stringify(each.content));
            expect(person.some(text => text.includes(PROMPT))).toBe(true);
            expect(person.filter(text => text.includes(PROMPT)).every(text => !text.includes(REMINDER))).toBe(true);
          }
        } finally {
          await world.close();
        }
      },
      120_000,
    );

  test.skipIf(skipSit)(
    'a failed hook trust check keeps the real launch working without hooks',
    async () => {
      if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the real program');
      const world = launchWorld({ binary, channel: 'typed', signalHooksTrusted: () => false });
      try {
        expect(await world.start()).toBe(true);
        await until('the composer', () => world.pane().includes('? for shortcuts'), world.pane);
        await Bun.sleep(2_000);
        expect(world.pane()).not.toContain('need review');
        await world.type(PROMPT);
        await until('the model answer', () => world.asked.length > 0, world.pane);
        expect(world.taskAsks).toEqual([]);
        expect(world.reports).toEqual([]);
      } finally {
        await world.close();
      }
    },
    120_000,
  );
});
