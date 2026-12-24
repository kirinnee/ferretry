import { afterEach, describe, expect, test } from 'bun:test';
import type { RunSpec } from '@ferretry/core-ferrets/contract';
import { registeredCodex } from './registered.ts';
import { seconds } from '@ferretry/std';

/** ONE body, registered by two tiers: `lib/transcript/rollout.ts` (unit ledger) and the harness adapter (integration ledger). */
export function registeredHarnessCases(): void {
  const ENV = {} as RunSpec['env'];
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  function fixture() {
    const box = registeredCodex();
    cleanups.push(box.cleanup);
    return box;
  }
  const line = (type: string, payload: unknown) =>
    `${JSON.stringify({ timestamp: '2026-10-20T09:00:00.000Z', type, payload })}\n`;
  const header = (id: string, home: string) =>
    line('session_meta', {
      id,
      cwd: '/work/project',
      runtime_workspace_roots: [`${home}/codex-correlation/unreachable`],
    });
  const message = (text: string) =>
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });

  describe('the registered Codex harness', () => {
    const LOADING = "Codex's model list is still loading; try again in a few seconds";
    const fastInput = (more: Record<string, unknown> = {}) => ({
      ferret: 'f1',
      name: 'wren',
      role: 'lead',
      harness: 'codex',
      folder: '/w',
      by: 'owner',
      model: 'gpt-x',
      fast: true,
      ...more,
    });
    const decideOf = (half: { hooks: unknown }) =>
      (half.hooks as Record<string, (input: unknown) => Promise<unknown>>)['start.decide'] as (
        input: unknown,
      ) => Promise<unknown>;
    const persistedCatalog = (box: ReturnType<typeof fixture>, readAtMs = 0) =>
      box.state.set('fastCatalog', {
        format: 1,
        readAt: new Date(readAtMs).toISOString(),
        choices: [
          { value: 'gpt-x', label: 'GPT-X', reasoningEfforts: [], fast: false },
          { value: 'gpt-y', label: 'GPT-Y', reasoningEfforts: [], fast: true },
        ],
      });

    test('(no guarantees row) the registered half listens for a ferret that stopped and a login that was revoked, and a ferret with no Codex home says nothing', async () => {
      const box = fixture();
      const { subscribers } = box.buildHalf() as unknown as {
        subscribers: Record<string, (payload: unknown) => Promise<void>>;
      };
      expect(Object.keys(subscribers).sort()).toEqual(['ferrets.changed', 'logins.changed']);

      await subscribers['ferrets.changed']?.({ ferret: 'f1', generation: 1, state: 'stopped' });
      await subscribers['ferrets.changed']?.({ ferret: 'f1', generation: 2, gone: true });
      await subscribers['logins.changed']?.({ loginId: 'work', change: 'removed' });

      expect(box.warnings).toEqual([]);
    });

    for (const channel of ['typed', 'protocol'] as const)
      test(`a ${channel} start and its resume hand Codex the size of the launch's compact part, and nothing without one`, async () => {
        const box = fixture();
        box.channel(channel);
        const harness = box.build();
        // The channel is the runtime's: a ferret that names none always runs typed.
        const plain = { ...box.spec(), runtime: 'runtime' };
        const sized = { ...plain, parts: [{ kind: 'compact' as const, at: 100_000 }] };
        expect((await harness.start(sized, box.runner, ENV)).ok).toBe(true);
        expect((await harness.resume(sized, box.runner, ENV, 'conv-1')).ok).toBe(true);
        expect((await harness.start(plain, box.runner, ENV)).ok).toBe(true);
        const words = box.texts;
        expect(words[2]).toContain(channel === 'protocol' ? 'app-server --listen' : '--ask-for-approval');
        expect(words.map(line => line.includes('model_auto_compact_token_limit=100000'))).toEqual([true, true, false]);
        expect(words[2]).not.toContain('model_auto_compact_token_limit');
      });

    test('(no guarantees row) O8-4 the held fast-start catalog is read by ONE job on the MAIN lane, five seconds after start (never the two-minute worker lane); there is no timer', () => {
      const box = fixture();
      box.buildHalf();
      expect(box.jobs.map(job => job.id).toSorted()).toEqual([
        'codex-fast-catalog',
        'codex-pin-refresh',
        'codex-report-hooks-check',
        'codex-snapshot-sweep',
      ]);
      const catalog = box.jobs.find(job => job.id === 'codex-fast-catalog');
      expect(catalog).toMatchObject({ schedule: { onceAfterStart: true, delay: seconds(5) } });
      expect(catalog).not.toHaveProperty('lane');
      // The pinned copy's refresh after a daemon update moves the pin: one run a little after boot, also off the worker lane.
      const refresh = box.jobs.find(job => job.id === 'codex-pin-refresh');
      expect(refresh).toMatchObject({ schedule: { onceAfterStart: true, delay: seconds(30) } });
      expect(refresh).not.toHaveProperty('lane');
      // The old shell snapshots of STOPPED ferrets (they may hold a login's key) go once after boot, also off the worker lane.
      const sweep = box.jobs.find(job => job.id === 'codex-snapshot-sweep');
      expect(sweep).toMatchObject({ schedule: { onceAfterStart: true, delay: seconds(45) } });
      expect(sweep).not.toHaveProperty('lane');
    });

    const hooksCheckOf = (box: ReturnType<typeof fixture>) => {
      const job = box.jobs.find(candidate => candidate.id === 'codex-report-hooks-check');
      if (job === undefined) throw new Error('the hooks check is not registered');
      return job;
    };
    const entriesOf = (run: RunSpec | undefined) => (run?.command.join(' ') ?? '').split('trusted_hash').length - 1;

    test('the FIRST Codex ferret after a daemon start carries our four hooks: Codex was asked before any launch', async () => {
      const box = fixture();
      box.codexPrints('0.174.0');
      const harness = box.build();
      const job = hooksCheckOf(box);
      expect(job).toMatchObject({ schedule: { onceAfterStart: true, delay: seconds(5) } });
      expect(job).not.toHaveProperty('lane');
      await job.run(new AbortController().signal);
      for (let turn = 0; turn < 50; turn++) await new Promise<void>(resolve => setImmediate(resolve));
      expect(box.catalogChildren).toHaveLength(1);
      expect(box.catalogChildren[0]?.kills).toBe(1);
      expect((await harness.start(box.spec(), box.runner, ENV)).ok).toBe(true);
      expect(entriesOf(box.commands[0])).toBe(4);
      // One question for both: the launch did not ask again.
      expect(box.catalogChildren).toHaveLength(1);
    });

    test('a Codex ferret started before that check has none of them, and a host without Codex starts nothing', async () => {
      const early = fixture();
      early.codexPrints('0.174.0');
      expect((await early.build().start(early.spec(), early.runner, ENV)).ok).toBe(true);
      expect(entriesOf(early.commands[0])).toBe(0);

      const bare = fixture();
      bare.missingCodex();
      bare.build();
      await hooksCheckOf(bare).run(new AbortController().signal);
      expect(bare.catalogChildren).toEqual([]);
    });

    test('(no guarantees row) #35 with NOTHING persisted and no read landed, a fast Codex start goes on without fast at once (E-266); a start that did not ask for fast is not', async () => {
      const box = fixture();
      const decide = decideOf(box.buildHalf());
      expect(await decide(fastInput())).toEqual({
        allow: false,
        reason: `Started without Fast: ${LOADING}`,
        code: 'fast_unverified',
      });
      expect(await decide(fastInput({ fast: false }))).toEqual({ allow: true });
      expect(await decide(fastInput({ fast: undefined }))).toEqual({ allow: true });
      // Asking for the catalog is what the refusal triggers: the job is kicked, not waited for.
      expect(box.kicks).toEqual(['codex-fast-catalog']);
    });

    test('(no guarantees row) r3 LOW-C once the boot read finds no Codex binary, a fast start goes on without fast saying "could not be found", not "still loading"; a non-fast start is not', async () => {
      const box = fixture();
      box.missingCodex();
      const decide = decideOf(box.buildHalf());
      // Before any read has looked, the true answer is still "loading".
      expect(await decide(fastInput())).toMatchObject({ allow: false, reason: `Started without Fast: ${LOADING}` });
      const job = box.jobs.find(candidate => candidate.id === 'codex-fast-catalog');
      await job?.run(new AbortController().signal);
      expect(box.catalogChildren).toHaveLength(0);
      expect(await decide(fastInput())).toEqual({
        allow: false,
        reason: 'Started without Fast: Codex could not be found, so its fast mode cannot be checked',
        code: 'fast_unverified',
      });
      expect(await decide(fastInput({ fast: false }))).toEqual({ allow: true });
    });

    test('(no guarantees row) #35 a persisted catalog decides a fast start at once, before any job has run', async () => {
      const box = fixture();
      persistedCatalog(box);
      const decide = decideOf(box.buildHalf());
      expect(await decide(fastInput({ model: 'gpt-x' }))).toEqual({
        allow: false,
        reason: 'GPT-X has no fast mode',
        code: 'unservable_model',
      });
      expect(await decide(fastInput({ model: 'gpt-y' }))).toEqual({ allow: true });
      expect(box.catalogChildren).toHaveLength(0);
      // Fresh, so no read is asked for.
      expect(box.kicks).toEqual([]);
    });

    test('(no guarantees row) #35 a stale persisted catalog is refreshed in the background, and the start is answered from what is held', async () => {
      const box = fixture();
      persistedCatalog(box, 0);
      box.setNowMs(300_001);
      const decide = decideOf(box.buildHalf());
      expect(await decide(fastInput({ model: 'gpt-x' }))).toMatchObject({
        allow: false,
        reason: 'GPT-X has no fast mode',
      });
      expect(box.kicks).toEqual(['codex-fast-catalog']);
      expect(box.catalogChildren).toHaveLength(0);
    });

    test('(no guarantees row) the boot job reads the catalog in the plugin folder with a throwaway HOME, keeps it in state, and a stop signal is passed to the child', async () => {
      const box = fixture();
      box.freeSleep();
      const decide = decideOf(box.buildHalf());
      expect(await decide(fastInput())).toMatchObject({ allow: false, reason: `Started without Fast: ${LOADING}` });
      const job = box.jobs.find(candidate => candidate.id === 'codex-fast-catalog');
      await job?.run(new AbortController().signal);
      expect(box.catalogChildren).toHaveLength(1);
      const child = box.catalogChildren[0];
      expect(child?.cwd?.startsWith(`${box.base}/catalog/`)).toBe(true);
      expect(child?.env?.HOME?.startsWith(`${box.base}/catalog/`)).toBe(true);
      expect(child?.env?.HOME).not.toBe('/fixture-owner');
      expect(box.state.get('fastCatalog')).toMatchObject({ format: 1, choices: [{ value: 'gpt-6-sol' }] });
      // The read landed, so the next fast start is decided from it.
      expect(await decide(fastInput({ model: 'gpt-6-sol' }))).toEqual({ allow: true });
      // A model the read list does not carry is not confirmed, so the start goes on without fast (E-266).
      expect(await decide(fastInput({ model: 'gpt-x' }))).toEqual({
        allow: false,
        reason: "Started without Fast: Codex's model list does not include gpt-x, so its fast mode cannot be confirmed",
        code: 'fast_unverified',
      });

      const stopped = fixture();
      stopped.freeSleep();
      stopped.buildHalf();
      const controller = new AbortController();
      controller.abort();
      const stoppedJob = stopped.jobs.find(candidate => candidate.id === 'codex-fast-catalog');
      await stoppedJob?.run(controller.signal);
      expect(stopped.state.get('fastCatalog')).toBeUndefined();
      expect(stopped.warnings).toHaveLength(1);
    });

    test('S42 homeFor names state/codex/agent-homes/<ferret> through its own root; the home is made private before any launch and no other home is used', async () => {
      const box = fixture();
      const harness = box.build();
      expect(await harness.homeFor('f1' as never)).toBe(`${box.base}/f1` as never);
      expect(await harness.homeFor('f2' as never)).toBe(`${box.base}/f2` as never);
      await expect(harness.homeFor('../f2' as never)).rejects.toThrow('plain name');

      // The home Ferrets used to hand every harness (its own shared agent-homes) is refused by prepare and by start.
      const shared = { ...box.spec('f1'), home: `${box.base.replace('/state/codex/', '/state/ferrets/')}` as never };
      await expect(harness.prepareHome(shared)).rejects.toThrow("not this ferret's Codex home");
      await expect(harness.start(shared, box.runner, ENV)).rejects.toThrow("not this ferret's Codex home");
      expect(box.privateDirectories).toEqual([]);
      expect(box.commands).toEqual([]);

      // A fresh ferret beside an existing one: prepared privately in homeFor's answer, then launched there.
      await harness.prepareHome({ ...box.spec('f1'), parts: [{ kind: 'instruction', id: 'i', text: 'be brief' }] });
      const fresh = box.spec('fresh');
      expect(fresh.home).toBe(await harness.homeFor('fresh' as never));
      await harness.prepareHome(fresh);
      expect((await harness.start(fresh, box.runner, ENV)).ok).toBe(true);
      expect(box.privateDirectories).toEqual([`${box.base}/f1`, `${box.base}/fresh`, `${box.base}/fresh`]);
      expect(box.commands[0]?.command.slice(0, 2)).toEqual(['env', `CODEX_HOME=${box.base}/fresh`]);
    });

    test('applies the live machine permission mode, trust, notices and no-alt-screen to every start and resume', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start({ ...spec, model: 'model-a', effort: 'high', prompt: 'hello' }, box.runner, ENV);
      box.mode('skip');
      await harness.resume(spec, box.runner, ENV, 'native-conversation');
      box.mode('auto');
      await harness.resume(spec, box.runner, ENV, 'native-conversation');
      for (const [index, command] of box.commands.map(item => item.command).entries()) {
        expect(command).toContain(index === 1 ? 'approval_policy="never"' : 'approval_policy="on-request"');
        expect(command).toContain(index === 1 ? 'sandbox_mode="danger-full-access"' : 'sandbox_mode="workspace-write"');
        expect(command).toContain(
          'projects={"/work/project"={trust_level="trusted"},"/work"={trust_level="untrusted"}}',
        );
        expect(command).toContain('--no-alt-screen');
        // File storage is forced on every launch: a sign-in kept in a keyring is one no link in this home could carry.
        const store = command.indexOf('cli_auth_credentials_store="file"');
        expect(store).toBeGreaterThan(0);
        expect(command[store - 1]).toBe('-c');
        expect(command.find(arg => arg.startsWith('notice='))).toContain('hide_full_access_warning=true');
        expect(command.find(arg => arg.startsWith('notice='))).toContain('hide_gpt-5.1-codex-max_migration_prompt');
        expect(command).toContain(`${spec.home}/codex-correlation/unreachable`);
      }
      // The start's task is typed as its turn-one pointer by Ferrets, never put on the argv as well (no double delivery).
      expect(box.commands[0]?.command).not.toContain('hello');
      expect(box.commands[1]?.command).toContain('native-conversation');
    });

    test('reads and finds owned transcript entries, usage and native conversation ids through declared roots', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      box.files.set(
        file,
        header('native-id', spec.home) +
          line('turn_context', { model: 'model-a' }) +
          line('event_msg', { type: 'task_started' }) +
          message('fixture-sensitive answer') +
          line('event_msg', {
            type: 'token_count',
            info: {
              last_token_usage: { input_tokens: 20, output_tokens: 5, cached_input_tokens: 7 },
              total_token_usage: { total_tokens: 25 },
            },
          }),
      );
      const entries = await harness.transcript.read(spec.ferret);
      const answer = entries.find(entry => entry.role === 'assistant');
      expect(answer?.text).toBe('[redacted] answer');
      expect(JSON.stringify(entries)).not.toContain('fixture-sensitive');
      expect(await harness.transcript.find(spec.ferret, answer?.id ?? '')).toEqual(answer);
      expect(await harness.transcript.read(spec.ferret, entries[0]?.id, 1)).toEqual(entries.slice(1, 2));
      expect(await harness.transcript.read(spec.ferret, 'missing-id')).toEqual([]);
      expect(await harness.usage.turns(spec.ferret)).toMatchObject([
        {
          turn: 1,
          at: '2026-10-20T09:00:00.000Z' as never,
          model: 'model-a',
          // Codex counts the 7 cached tokens INSIDE its 20; usage is the uncached 13 beside the 7.
          inputTokens: 13,
          outputTokens: 5,
          cacheReadTokens: 7,
        },
      ]);
      expect(await harness.usage.turns(spec.ferret, '2026-11-01T00:00:00.000Z' as never)).toEqual([]);
      // U5: the stamp names the proved rollout, and the tail carries kinds and counts, never the answer's words.
      expect((await harness.transcriptStamp?.(spec.ferret))?.file).toBe(file);
      const tail = await harness.transcriptTail?.(spec.ferret, 50);
      if (tail?.kind !== 'read') throw new Error('the tail reads');
      expect(tail.records.map(record => record.kind)).toContain('turn');
      expect(tail.records.find(record => record.kind === 'usage')).toMatchObject({ inputTokens: 13, outputTokens: 5 });
      expect(JSON.stringify(tail)).not.toContain('answer');
      const history = '/fixture-owner/.codex/sessions/2026/10/20/rollout-import.jsonl';
      box.files.set(history, header('import-native', '/another-home'));
      expect(await harness.conversations.list('/work/project' as never)).toEqual([
        { id: 'import-native', folder: '/work/project', updatedAt: box.at },
      ]);
      expect(await harness.conversations.list('/other' as never)).toEqual([]);
      expect(box.rootsUsed.every(root => ['agent-homes', 'downloads', 'harness-history'].includes(root.name))).toBe(
        true,
      );
      expect(box.reads.every(path => path.endsWith('.jsonl') || path.endsWith('rollout-binding.json'))).toBe(true);
      expect((await box.build().transcript.read(spec.ferret)).length).toBe(entries.length);
    });

    test('historySources offers the owner’s ~/.codex and each ferret home as read-only trees', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      box.files.set(
        '/fixture-owner/.codex/sessions/2026/10/20/rollout-import.jsonl',
        header('import-native', '/elsewhere'),
      );
      box.files.set(`${spec.home}/sessions/2026/10/20/rollout-mine.jsonl`, header('mine', spec.home));

      const sources = await harness.historySources?.();

      const owner = sources?.find(source => source.kind === 'computer');
      const mine = sources?.find(source => source.kind === 'ferret-home' && source.label === spec.ferret);
      expect(owner?.label).toBe('owner');
      expect((await owner?.files.entries('sessions/2026/10/20'))?.map(entry => entry.name)).toEqual([
        'rollout-import.jsonl',
      ]);
      expect((await mine?.files.entries('sessions/2026/10/20'))?.map(entry => entry.name)).toEqual([
        'rollout-mine.jsonl',
      ]);
      expect(Object.keys(owner?.files ?? {}).sort()).toEqual(['entries', 'read', 'stat']);
      expect(box.rootsUsed.every(root => ['agent-homes', 'downloads', 'harness-history'].includes(root.name))).toBe(
        true,
      );
    });

    test('U5 a newest record larger than the tail window reads as a turn at work, never as no records', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      const big = (bytes: number) =>
        line('response_item', { type: 'function_call_output', call_id: 'c1', output: 'x'.repeat(bytes) });
      box.files.set(file, header('native-id', spec.home) + message('done') + big(600 * 1024));

      const tail = await harness.transcriptTail?.(spec.ferret, 50);

      // 600 KB: past the 512 KB window, so no whole record is read. The turn is at work, not "no transcript".
      expect(tail).toEqual({ kind: 'read', records: [{ kind: 'work' }] });

      // A small record after it brings the window back to ordinary records.
      box.files.set(file, `${box.files.get(file)}${message('next')}`);
      const after = await harness.transcriptTail?.(spec.ferret, 50);
      if (after?.kind !== 'read') throw new Error('the tail reads');
      expect(after.records).not.toEqual([{ kind: 'work' }]);
    });

    test('BG-041 a cut record followed by a token_count line or an unfinished one still reads as a turn at work', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      const big = line('response_item', {
        type: 'function_call_output',
        call_id: 'c1',
        output: 'x'.repeat(600 * 1024),
      });
      const tokens = line('event_msg', {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 20, output_tokens: 5 }, total_token_usage: { total_tokens: 25 } },
      });

      // The bookkeeping line after the cut record says nothing of the turn: the usage is kept and the turn is at work.
      box.files.set(file, header('native-id', spec.home) + message('done') + big + tokens);
      const afterTokens = await harness.transcriptTail?.(spec.ferret, 50);
      if (afterTokens?.kind !== 'read') throw new Error('the tail reads');
      expect(afterTokens.records.map(record => record.kind)).toEqual(['usage', 'work']);

      // An unfinished line (being written right now) after it: the same.
      box.files.set(file, `${box.files.get(file)}{"timestamp":"2026-10-20T09:00:00.000Z","type":"resp`);
      const afterUnfinished = await harness.transcriptTail?.(spec.ferret, 50);
      if (afterUnfinished?.kind !== 'read') throw new Error('the tail reads');
      expect(afterUnfinished.records.at(-1)).toEqual({ kind: 'work' });

      // A whole message after the cut record decides the turn itself: no mark is added.
      box.files.set(file, header('native-id', spec.home) + message('done') + big + tokens + message('next'));
      const decided = await harness.transcriptTail?.(spec.ferret, 50);
      if (decided?.kind !== 'read') throw new Error('the tail reads');
      expect(decided.records.map(record => record.kind)).toEqual(['usage', 'message']);
    });

    test('BG-041 a developer note after the cut record is not a record that says where the turn stands, so the turn still reads as at work', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      const big = line('response_item', {
        type: 'function_call_output',
        call_id: 'c1',
        output: 'x'.repeat(600 * 1024),
      });
      const note = line('response_item', {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: 'a note' }],
      });

      // The note is kept (it is a record), and the window is marked: the fold skips the note, so alone it reads no phase.
      box.files.set(file, header('native-id', spec.home) + message('done') + big + note);
      const afterNote = await harness.transcriptTail?.(spec.ferret, 50);
      if (afterNote?.kind !== 'read') throw new Error('the tail reads');
      expect(afterNote.records).toMatchObject([{ kind: 'message', role: 'developer' }, { kind: 'work' }]);
      expect(afterNote.records).toHaveLength(2);

      // A final message after the note still ends the turn: it decides, and no mark is added.
      box.files.set(file, header('native-id', spec.home) + message('done') + big + note + message('next'));
      const decided = await harness.transcriptTail?.(spec.ferret, 50);
      if (decided?.kind !== 'read') throw new Error('the tail reads');
      expect(decided.records.map(record => record.kind)).toEqual(['message', 'message']);
    });

    test('BG-042 a stop forgets what was proved about the ferret’s rollout, so the next read proves it afresh', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      box.files.set(file, header('native-id', spec.home) + message('done'));
      const stopped: string[] = [];
      const stopper = {
        stop: async (_handle: unknown, how: string) => void stopped.push(how),
      } as unknown as Parameters<NonNullable<typeof harness.stop>>[2];

      // Proved once, then remembered: the second tail walks no rollout head.
      await harness.transcriptTail?.(spec.ferret, 50);
      const proving = box.windows.length;
      await harness.transcriptTail?.(spec.ferret, 50);
      expect(box.windows.length).toBe(proving);

      // A stop (even one whose runner throws) drops the proof: the next tail proves it afresh.
      await harness.stop(spec.ferret, '%1' as never, stopper, 'now');
      expect(stopped).toEqual(['now']);
      await harness.transcriptTail?.(spec.ferret, 50);
      expect(box.windows.length).toBeGreaterThan(proving);
      const proved = box.windows.length;
      const failing = {
        stop: async () => {
          throw new Error('the pane would not stop');
        },
      } as unknown as Parameters<NonNullable<typeof harness.stop>>[2];
      await expect(harness.stop(spec.ferret, '%1' as never, failing, 'now')).rejects.toThrow('would not stop');
      await harness.transcriptTail?.(spec.ferret, 50);
      expect(box.windows.length).toBeGreaterThan(proved);
    });

    test('refuses the baseline, same-folder strangers and ambiguous ownership; resumes only the native id after restart', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      const old = `${spec.home}/sessions/rollout-old.jsonl`;
      box.files.set(old, header('baseline', spec.home) + message('old'));
      await harness.start(spec, box.runner, ENV);
      box.files.set(
        `${spec.home}/sessions/stranger.jsonl`,
        header('stranger', '/somebody-else') + message('wrong ferret'),
      );
      expect(await harness.transcript.read(spec.ferret)).toEqual([]);
      const owned = `${spec.home}/sessions/one.jsonl`;
      box.files.set(owned, header('native-one', spec.home) + message('right ferret'));
      expect((await harness.transcript.read(spec.ferret)).map(entry => entry.text)).toEqual(['right ferret']);
      const ambiguous = `${spec.home}/sessions/two.jsonl`;
      box.files.set(ambiguous, header('native-two', spec.home) + message('ambiguous'));
      expect(await harness.transcript.read(spec.ferret)).toEqual([]);
      await harness.resume(spec, box.runner, ENV, 'native-one');
      expect((await box.build().transcript.read(spec.ferret)).map(entry => entry.text)).toEqual(['right ferret']);
      const other = box.spec('f2');
      expect(await harness.transcript.read(other.ferret)).toEqual([]);
      box.files.delete(owned);
      expect(await harness.transcript.read(spec.ferret)).toEqual([]);
    });

    test('codex-resume-id: start, rollout proved, stop, then resume names the proved id on the argv (`resume <id>`)', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      // Nothing written yet: nothing proved.
      expect(await harness.provedConversation?.(spec.ferret)).toBeUndefined();
      const file = `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`;
      box.files.set(file, header('native-proved', spec.home) + message('first turn'));
      const stopper = { stop: async () => undefined } as unknown as Parameters<NonNullable<typeof harness.stop>>[2];
      await harness.stop(spec.ferret, '%1' as never, stopper, 'now');

      // A stopped ferret's rollout is still proved (from the launch's binding), by a daemon that restarted too.
      const proved = await box.build().provedConversation?.(spec.ferret);
      expect(proved).toEqual({ id: 'native-proved', file, home: spec.home });

      await harness.resume(spec, box.runner, ENV, proved?.id as string);
      const argv = box.commands.at(-1)?.command ?? [];
      const at = argv.indexOf('resume');
      expect(at).toBeGreaterThan(0);
      expect(argv[at + 1]).toBe('native-proved');
      // And the resumed launch proves the same conversation by its native id.
      expect(await harness.provedConversation?.(spec.ferret)).toEqual({ id: 'native-proved', file, home: spec.home });
    });

    test('codex-resume-id: never proves a rollout that is not provably this ferret’s (baseline, stranger, two candidates)', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      box.files.set(`${spec.home}/sessions/rollout-old.jsonl`, header('baseline', spec.home) + message('old'));
      await harness.start(spec, box.runner, ENV);
      // A rollout that was there before the launch is somebody else's, correlated or not.
      expect(await harness.provedConversation?.(spec.ferret)).toBeUndefined();
      // A new rollout without this launch's correlation marker is a stranger's, however recent.
      box.files.set(`${spec.home}/sessions/stranger.jsonl`, header('stranger', '/somebody-else') + message('x'));
      expect(await harness.provedConversation?.(spec.ferret)).toBeUndefined();
      box.files.set(`${spec.home}/sessions/one.jsonl`, header('native-one', spec.home) + message('mine'));
      expect((await harness.provedConversation?.(spec.ferret))?.id).toBe('native-one');
      // Two correlated: ambiguous, so none is claimed.
      box.files.set(`${spec.home}/sessions/two.jsonl`, header('native-two', spec.home) + message('also'));
      expect(await harness.provedConversation?.(spec.ferret)).toBeUndefined();
      // Another ferret proves nothing from this one's home.
      expect(await harness.provedConversation?.(box.spec('f2').ferret)).toBeUndefined();
    });

    test('discovery reads only head and tail windows; only the owned rollout is read whole', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const filler = message('x'.repeat(1_000)).repeat(400);
      // A compacted rollout: its header names no correlation path, its tail re-states it.
      const owned = `${spec.home}/sessions/compacted.jsonl`;
      box.files.set(
        owned,
        line('session_meta', { id: 'native-compacted', cwd: '/work/project' }) +
          filler +
          message(`brief in ${spec.home}/codex-correlation/unreachable`) +
          message('right ferret'),
      );
      const stranger = `${spec.home}/sessions/stranger.jsonl`;
      box.files.set(stranger, header('stranger', '/somebody-else') + filler);
      expect((await harness.transcript.read(spec.ferret)).at(-1)?.text).toBe('right ferret');
      expect(box.reads.filter(path => path.endsWith('.jsonl'))).toEqual([owned]);
      expect(box.windows.every(read => read.length <= 256 * 1024)).toBe(true);
      expect(box.windows.some(read => read.path === stranger && read.offset > 0)).toBe(true);
      expect(await harness.conversations.list(undefined)).toEqual([]);
    });

    test('follows complete appended records once and stops when aborted', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const file = `${spec.home}/sessions/follow.jsonl`;
      box.files.set(file, header('native-follow', spec.home) + message('first') + message('second').slice(0, -2));
      const abort = new AbortController();
      const stream = harness.transcript.follow(spec.ferret, abort.signal)[Symbol.asyncIterator]();
      expect((await stream.next()).value?.text).toBe('first');
      box.onSleep(() => box.files.set(file, header('native-follow', spec.home) + message('first') + message('second')));
      expect((await stream.next()).value?.text).toBe('second');
      abort.abort();
      expect((await stream.next()).done).toBe(true);
    });

    test('fails closed when transcript redaction fails', async () => {
      const box = fixture();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      box.files.set(`${spec.home}/sessions/owned.jsonl`, header('native', spec.home) + message('fixture-sensitive'));
      box.failRedaction();
      expect(harness.transcript.read(spec.ferret)).rejects.toThrow('redaction unavailable');
    });
  });
}
