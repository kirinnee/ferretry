/**
 * Step 10 — the ferret's own `fy` while ANOTHER `fy` stands first in the person's shell files (a computer that still has an older
 * Ferretry). The ferret asks its shell which `fy` it finds, which Ferretry variables it holds (names only), who `fy status --subtree`
 * says it is, and says "done" with `fy signal done`: the answers must come from the ferret's own `fy`, as that ferret, never
 * "unauthorized", never the other one. A CONTROL ferret does the same before the other `fy` is put in place, so a red can be told
 * from a broken rig.
 * Fault it would have caught: Codex "unauthorized" on 73293c8341 (its shell took the other `fy` from a snapshot of the person's file).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Ctx, type Facts, type StepDef, knownStateOf, lastSeen, newNonce, startFerret, waitFor } from '../ctx.ts';

const prompt = (nonce: string): string =>
  [
    nonce,
    'RUN: echo "which-fy=$(command -v fy)"',
    'RUN: env | grep -o "^FY_[A-Z_]*" | sort | tr "\\n" " "; echo',
    'RUN: fy status --subtree; echo "status-rc=$?"',
    // last: saying done ends the ferret, and a program that ends with it asks its model for nothing more
    'RUN: fy signal done "matrix-done"; echo "signal-rc=$?"',
  ].join('\n');

/** The daemon wrote the words of `fy signal done` as this ferret's summary: it accepted the signal from THIS ferret (no rc is ever assumed). */
const signalAccepted = (ctx: Ctx, id: string): boolean => {
  const file = join(ctx.world.fyHome, 'state', 'ferrets', id, 'summary.md');
  return existsSync(file) && readFileSync(file, 'utf8').includes('matrix-done');
};

const attempt = async (ctx: Ctx, name: string): Promise<Facts> => {
  const s = await startFerret(ctx, { name, prompt: prompt(newNonce()) });
  const asked = (): string =>
    ctx.model
      .of(s.id)
      .map(x => x.asked)
      .join('\n');
  const finished =
    s.id !== '' &&
    (await waitFor(
      'the daemon took the signal',
      () => signalAccepted(ctx, s.id) && lastSeen(ctx, s.id) !== undefined,
      120_000,
      300,
    ));
  await waitFor('state settles', async () => ['idle', 'stopped'].includes(await knownStateOf(ctx, s.id)), 30_000, 400);
  const results = (lastSeen(ctx, s.id)?.results ?? []).map(r => r.text.replace(/\s+/gu, ' ').trim().slice(0, 700));
  return {
    started: s.status < 300 && s.id !== '',
    finished,
    results,
    signalCalled: asked().includes('signal done'),
    signalAccepted: signalAccepted(ctx, s.id),
    stateAfter: await knownStateOf(ctx, s.id),
  };
};

export const s10: StepDef = {
  id: '10',
  name: "The ferret's own fy with another fy first",
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const control = await attempt(ctx, 'OwnFyControl');
    const other = join(ctx.world.userHome, '.local', 'bin');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'fy'), '#!/bin/sh\necho OTHER-FY-RAN unauthorized\nexit 7\n');
    chmodSync(join(other, 'fy'), 0o755);
    const put = `export PATH="${other}:$PATH"\n`;
    for (const file of ['.bashrc', '.zshrc']) writeFileSync(join(ctx.world.userHome, file), put);
    for (const file of ['.profile', '.bash_profile', '.zprofile'])
      writeFileSync(join(ctx.world.userHome, file), '[ -n "$BASH_VERSION" ] && [ -f ~/.bashrc ] && . ~/.bashrc\n');
    const withOther = await attempt(ctx, 'OwnFyOther');
    return { ownFy: join(ctx.world.bin, 'fy'), otherFy: join(other, 'fy'), control, withOther };
  },
};
