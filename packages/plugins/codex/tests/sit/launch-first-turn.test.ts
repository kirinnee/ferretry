/**
 * The launch itself, on the pinned Codex: the real harness builds the pane command, a private tmux runs it, and the first
 * typed words must reach the model. Every other Codex SIT writes its own pane command, so none of them saw a launch that
 * opened on a question of Codex's ("Hooks need review") with nobody there to answer it. No login, a loopback model.
 */
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { launchText } from '../support/launch-text.ts';
import { launchWorld, until } from '../support/launch-world.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const WORDS = 'FIRST_TURN_SYNTHETIC';

/** The daemon's `sh` is its PATH's: dash on Debian and Ubuntu, bash in this repository's shell. The live pane is a script, so both. */
const LAUNCHES = [
  { channel: 'typed', shell: '/bin/bash' },
  { channel: 'protocol', shell: '/bin/bash' },
  { channel: 'protocol', shell: '/bin/dash' },
] as const;

for (const { channel, shell } of LAUNCHES.filter(each => existsSync(each.shell)))
  test.skipIf(skipSit)(
    `a ${channel} start under ${shell}, then its resume, takes its first words with no question of Codex's in the way`,
    async () => {
      if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
      const world = launchWorld({ binary, channel, shell, signalHooksTrusted: () => true });
      const takesWords = async (words: string): Promise<void> => {
        await until('the composer', () => world.pane().includes('? for shortcuts'), world.pane);
        // Codex draws its composer for up to a second before it asks a startup question over it.
        await Bun.sleep(2_000);
        expect(world.pane()).not.toContain('need review');
        await world.type(words);
        await until('the words at the model', () => world.asked.some(body => body.includes(words)), world.pane);
      };
      try {
        expect(await world.start()).toBe(true);
        // A protocol start's script, our hooks in it, is a file: its line only names it (a resume opens the normal window).
        const line = world.commands[0] ?? [];
        expect(launchText(line)).toContain('trusted_hash');
        if (channel === 'protocol') expect(line.join(' ')).not.toMatch(/app-server|trusted_hash|hook-event/u);
        await takesWords(WORDS);
        expect(await world.resume()).toBe(true);
        await takesWords(`${WORDS}_AGAIN`);
      } finally {
        await world.close();
      }
    },
    120_000,
  );
