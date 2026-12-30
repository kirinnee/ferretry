/**
 * A ferret asks for what a PROJECT uses (`host/config/ferret-asks.ts`): the runtime its ferrets start on (a setting of its file) and the Git
 * accounts it links (a list kept outside the file, given by `config.ask-list`) are ONE request, with ONE yes. The project is shown by its name,
 * never by its number. Made-up names only.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { errorResponse } from '../../../contract/http.ts';
import type { ConfigAskList, ConfigAskTitle } from '../../../contract/kernel.ts';
import type { ConfigDeclaration } from '../../../host/config/claims.ts';
import { refusal, say, tick, WREN, world } from './ferret-asks-world.ts';

const GARDEN = '11111111-1111-4111-8111-111111111111';
const FILE = `projects/${GARDEN}.yaml`;
const PROJECT = defineConfig({
  collection: 'projects',
  name: /^[0-9a-f-]{36}$/u,
  schema: z.strictObject({ defaults: z.strictObject({ runtime: z.string().optional() }).optional() }),
  axis: 'configure',
  loosens: () => [],
  names: { 'defaults.runtime': 'AI login (runtime) of its ferrets' },
  inForce: written => ({ defaults: { runtime: written?.defaults?.runtime ?? 'the machine’s default runtime' } }),
});
const DEFS = [{ plugin: 'projects', def: PROJECT }] as unknown as readonly ConfigDeclaration[];

const title: ConfigAskTitle = { read: async item => (item === GARDEN ? 'Garden (+garden)' : undefined) };
const ACCOUNTS: Readonly<Record<string, string>> = { a1: 'acorn-bot', a2: 'birch-team', a3: 'cedar-co' };

/** A list as Git accounts keeps it: names in, refs out, and the write that holds only if the list is still what was shown. */
const lists = (start: readonly string[] = ['a1']) => {
  const state = {
    refs: [...start],
    writes: [] as (readonly string[])[],
    fail: undefined as string | undefined,
    meaning: { ...ACCOUNTS },
  };
  const list: ConfigAskList = {
    read: async item =>
      item === GARDEN
        ? { names: state.refs.map(ref => state.meaning[ref] ?? 'an account that is gone'), refs: [...state.refs] }
        : undefined,
    after: async (_item, wished) => {
      const refs: string[] = [];
      for (const word of wished) {
        const found = Object.entries(state.meaning).find(([, name]) => name === word);
        if (found === undefined) return { ok: false, sentence: `there is no Git account called "${word}"` };
        refs.push(found[0]);
      }
      return { ok: true, names: refs.map(ref => state.meaning[ref] ?? ref), refs };
    },
    write: async (_item, refs, was) => {
      if (state.fail !== undefined) return { ok: false, sentence: state.fail };
      if (JSON.stringify(was) !== JSON.stringify(state.refs))
        return { ok: false, sentence: 'the Git accounts changed since they were shown' };
      state.writes.push(refs);
      state.refs = [...refs];
      return { ok: true };
    },
  };
  return { state, list };
};

const RUNTIME = { path: FILE, key: ['defaults', 'runtime'], value: 'fern-main' };
const ACCOUNTS_ASK = (...names: string[]) => ({ path: FILE, key: ['accounts'], value: names });
const project = (more: Partial<Parameters<typeof world>[0]> = {}) => world({ defs: DEFS, title, ...more });

describe('a ferret asks for what a project uses', () => {
  test('the runtime alone needs only the title: with Git accounts off it is asked, shown by the project name, and its yes writes the file', async () => {
    const w = await project();
    expect(await w.set([RUNTIME])).toContain('Asked the owner to change');
    const ask = await w.one();
    expect(ask.names).toEqual(['Garden (+garden)']);
    expect(ask.files?.[0]).toMatchObject({ title: 'Garden (+garden)', isNew: true });
    expect(ask.files?.[0]?.lines[0]).toMatchObject({
      key: 'defaults › runtime',
      name: 'AI login (runtime) of its ferrets',
      to: 'fern-main',
      fromHolds: 'the machine’s default runtime',
    });
    // The number is nowhere a person reads.
    expect(JSON.stringify(w.raised)).not.toContain(GARDEN);
    expect(JSON.stringify(ask.names)).not.toContain(GARDEN);
    expect(await say(w, 'yes')).toMatchObject({ status: 200, outcome: 'allowed' });
    expect(await w.read(FILE)).toContain('fern-main');
    w.stop();
  });

  test('a project nobody knows cannot be asked about, and neither can a list without a provider: one sentence, nothing asked', async () => {
    const w = await project();
    const none = await refusal(
      async () => await w.set([{ ...RUNTIME, path: 'projects/22222222-2222-4222-8222-222222222222.yaml' }]),
    );
    expect(none).toMatchObject({ status: 404 });
    const off = await refusal(async () => await w.set([RUNTIME, ACCOUNTS_ASK('acorn-bot')]));
    expect(off).toMatchObject({ status: 503, code: 'unavailable' });
    expect(off.message).toContain('Git accounts is off');
    expect(await w.list()).toHaveLength(0);
    expect(w.raised).toHaveLength(0);
    w.stop();
  });

  test('ONE request for both, ONE yes: the card shows the name, both lines, and what the accounts allow more of; yes writes the file then the list', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([RUNTIME, ACCOUNTS_ASK('acorn-bot', 'birch-team')]);
    const [ask] = await w.list();
    expect(w.raised).toHaveLength(1);
    expect(ask?.files).toHaveLength(1);
    const lines = ask?.files?.[0]?.lines ?? [];
    expect(lines.map(line => line.key)).toEqual(['defaults › runtime', 'accounts']);
    expect(lines[1]).toMatchObject({ name: 'Git accounts', from: 'acorn-bot', to: 'acorn-bot, birch-team' });
    expect(ask?.files?.[0]?.loosens.join(' ')).toContain('birch-team');
    expect(ask?.files?.[0]?.loosens.join(' ')).toContain('gets it as well');
    expect(await say(w, 'yes')).toMatchObject({ status: 200, outcome: 'allowed' });
    expect(await w.read(FILE)).toContain('fern-main');
    expect(state.writes).toEqual([['a1', 'a2']]);
    // No Undo for a Git account link, and the card says so.
    const gone = await w.list();
    expect(gone[0]?.says).toContain('No Undo is offered');
    expect(gone[0]?.undo).toBeUndefined();
    w.stop();
  });

  test('accounts alone: the file is not written, and a list that stands as asked says it was done already', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([ACCOUNTS_ASK('birch-team')]);
    expect(await say(w, 'yes')).toMatchObject({ status: 200 });
    expect(state.refs).toEqual(['a2']);
    expect(await w.read(FILE)).toBeUndefined();
    expect(await w.set([ACCOUNTS_ASK('birch-team')])).toContain('says so already');
    w.stop();
  });

  test('a name nobody knows is refused with the list’s own sentence, and nothing is asked', async () => {
    const { list } = lists();
    const w = await project({ list });
    const no = await refusal(async () => await w.set([ACCOUNTS_ASK('nobody')]));
    expect(no.message).toContain('no Git account called "nobody"');
    expect(w.raised).toHaveLength(0);
    w.stop();
  });

  test('a list that moved between the showing and the yes: nothing is changed, not even the file, and the card is read again', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([RUNTIME, ACCOUNTS_ASK('acorn-bot', 'birch-team')]);
    const { id, etag } = await w.one();
    state.refs = ['a3'];
    expect(await refusal(async () => await w.answer({ id, etag, answer: 'yes' }))).toMatchObject({ status: 409 });
    expect(state.writes).toEqual([]);
    expect(await w.read(FILE)).toBeUndefined();
    w.stop();
  });

  test('a name that now means ANOTHER account is another card: the yes shown for the first changes nothing (refs are compared, not names)', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([ACCOUNTS_ASK('birch-team')]);
    const { id, etag } = await w.one();
    state.meaning = { ...state.meaning, a2: 'x-gone', a3: 'birch-team' };
    expect(await refusal(async () => await w.answer({ id, etag, answer: 'yes' }))).toMatchObject({ status: 409 });
    expect(state.writes).toEqual([]);
    expect(state.refs).toEqual(['a1']);
    w.stop();
  });

  test('one yes, two writes, the second fails: each half is said as it stands, to the person and to the ferret', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([RUNTIME, ACCOUNTS_ASK('birch-team')]);
    state.fail = 'the Git accounts changed since they were shown';
    const { id, etag } = await w.one();
    const answer = await refusal(async () => await w.answer({ id, etag, answer: 'yes' }));
    expect(answer.status).toBe(409);
    expect(answer.message).toContain('the settings are changed');
    expect(answer.message).toContain('the Git accounts are NOT');
    expect(await w.read(FILE)).toContain('fern-main');
    expect(state.refs).toEqual(['a1']);
    await tick();
    expect(w.told.at(-1)?.text).toContain('the Git accounts are NOT and stand as they were');
    w.stop();
  });

  test('the filesystem right is asked beside the settings one, before the first write; without it nothing is written', async () => {
    const asked: { act: string; alsoFilesystem?: true }[] = [];
    const { state, list } = lists(['a1']);
    const w = await project({
      list,
      judge: input => {
        asked.push({ act: input.act, ...(input.alsoFilesystem === true ? { alsoFilesystem: true as const } : {}) });
        return input.alsoFilesystem === true && input.act !== 'read'
          ? { allowed: false, response: errorResponse(403, 'this device may not change files', 'forbidden') }
          : { allowed: true, mayLoosen: true };
      },
    });
    await w.set([RUNTIME, ACCOUNTS_ASK('birch-team')]);
    const { id, etag } = await w.one();
    expect((await w.answer({ id, etag, answer: 'yes' })).status).toBe(403);
    expect(state.writes).toEqual([]);
    expect(await w.read(FILE)).toBeUndefined();
    expect(asked.some(each => each.alsoFilesystem === true)).toBe(true);
    // The runtime alone never asks it.
    const alone = await project({
      judge: input => {
        expect(input.alsoFilesystem).toBeUndefined();
        return { allowed: true, mayLoosen: true };
      },
    });
    await alone.set([RUNTIME]);
    expect(await say(alone, 'yes')).toMatchObject({ status: 200 });
    w.stop();
    alone.stop();
  });

  test('a no changes nothing, and a ferret may not ask the same again for a day', async () => {
    const { state, list } = lists(['a1']);
    const w = await project({ list });
    await w.set([ACCOUNTS_ASK('birch-team')]);
    expect(await say(w, 'no')).toMatchObject({ status: 200, outcome: 'refused' });
    expect(state.writes).toEqual([]);
    expect(await refusal(async () => await w.set([ACCOUNTS_ASK('birch-team')]))).toMatchObject({
      code: 'refused_lately',
    });
    expect(WREN).toBeDefined();
    w.stop();
  });
});
