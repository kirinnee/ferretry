/**
 * A Tail host on its own machine reads transcripts from ITS OWN harness homes and from nothing else. The daemon it links to
 * names no folder: `fyd tails link` computes them here, and the transcript reader holds every path to them.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostedProgramContext, HostedProgramFactory, ProcessIdentity } from '@ferretry/kernel/contract/bus';
import { link } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';
import tailsProgram from '../../../tail/hosted.ts';
import { transcriptRootsOf } from '../../../tail/lib/roots.ts';

let folder = '';
let saved: string | undefined;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'linked-roots-'));
  saved = process.env.FY_HOME;
  process.env.FY_HOME = join(folder, 'home');
});

afterEach(async () => {
  if (saved === undefined) delete process.env.FY_HOME;
  else process.env.FY_HOME = saved;
  await rm(folder, { recursive: true, force: true });
});

/** Runs `fyd tails link` on an already paired machine whose daemon is away, and answers with what its program was given. */
async function environmentOfLinkedHost(): Promise<Readonly<Record<string, string>>> {
  let given: Readonly<Record<string, string>> = {};
  const program: HostedProgramFactory = {
    word: 'tails',
    owner: 'ferrets',
    build: async context => {
      given = context.environment;
      return { methods: {}, handlers: {}, start: () => undefined, stop: async () => undefined };
    },
  };
  const ports = link.realTailsLinkPorts([], { hostedPrograms: [program], tailHalves: [] });
  const keys = join(ports.home, 'state', 'tails-link');
  await (await ports.files.key(keys)).paired('host-1');
  await ports.files.write(join(keys, 'link.json'), JSON.stringify({ url: 'http://away.test', daemonId: 'daemon' }));
  await link.runTailsLink({ ...ports, dial: async () => undefined, say: () => undefined, stopped: async () => {} });
  return given;
}

describe('the transcripts a linked Tail host may read', () => {
  test('are those under its own harness homes; a path outside them is refused, a link out of them too', async () => {
    // Arrange
    const state = join(folder, 'home');
    const inside = join(state, 'fleet', 'homes', 'runtime-a', 'session.jsonl');
    const outside = join(folder, 'elsewhere', 'session.jsonl');
    const linkOut = join(state, 'fleet', 'homes', 'runtime-a', 'escape.jsonl');
    await mkdir(join(state, 'fleet', 'homes', 'runtime-a'), { recursive: true });
    await mkdir(join(folder, 'elsewhere'), { recursive: true });
    await writeFile(inside, 'a line of invented talk\n');
    await writeFile(outside, 'not for this host\n');
    await symlink(outside, linkOut);

    // Act
    const roots = transcriptRootsOf((await environmentOfLinkedHost()).ROOTS);
    const files = nodeTranscriptFiles({ roots });
    const read = await files.read(inside, 0, 1024);

    // Assert
    expect(roots).toEqual([
      join(homedir(), '.claude'),
      join(homedir(), '.codex'),
      join(state, 'fleet', 'homes'),
      join(state, 'state', 'claude-code', 'history-pool', 'projects'),
      join(state, 'state', 'codex', 'history-pool', 'sessions'),
      join(state, 'state', 'claude-code', 'agent-homes'),
      join(state, 'state', 'codex', 'agent-homes'),
      join(state, 'state', 'copilot', 'agent-homes'),
      join(state, 'state', 'kiro', 'agent-homes'),
      join(state, 'state', 'opencode', 'agent-homes'),
      join(state, 'state', 'acp', 'transcripts'),
    ]);
    expect(read.ok && new TextDecoder().decode(read.value.bytes)).toBe('a line of invented talk\n');
    expect(await files.read(outside, 0, 1024)).toMatchObject({ ok: false, error: 'unreadable' });
    expect((await files.read(linkOut, 0, 1024)).ok).toBe(false);
  });
});

describe('a linked Tail host on a machine that runs Ferretry itself', () => {
  /** The real program, built as a hosted process builds it. */
  const built = async (environment: Readonly<Record<string, string>>) => {
    const context: HostedProgramContext = {
      clock: fixedClock(),
      say: () => undefined,
      identity: {} as ProcessIdentity,
      halves: [],
      environment,
      host: (async () => ({ ok: true, value: { masked: [], partial: [] } })) as never,
      announce: () => undefined,
    };
    return await tailsProgram.build(context);
  };

  test("holds its own log beside the machine's own Tail host, both open at once", async () => {
    // Arrange: the daemon's own Tail host is up, on the folder the daemon gives it.
    const own = await built({ STATE: join(folder, 'home', 'state', 'tails'), ROOTS: '[]' });

    // Act
    const linked = await built(await environmentOfLinkedHost());

    // Assert
    expect(['refused' in own, 'refused' in linked]).toEqual([false, false]);
    for (const program of [own, linked]) if (!('refused' in program)) await program.stop();
  });
});
