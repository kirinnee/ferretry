/** Repeatable owner walk: bun scripts/test/loop-money/walk.ts. Temp home, fake model, no provider or account. */
import { strict as assert } from 'node:assert';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { UsageApi } from '../../../packages/plugins/usage/contract/index.ts';
import { LoopStart } from '../../../packages/core/ferrets/contract/hooks/loop-start.hook.ts';
import { MoneyService } from '../../../packages/plugins/loops/daemon/lib/rounds/money-service.ts';
import type { PluginClient } from '../../../packages/core/kernel/manifest/index.ts';
import { MoneyRecoverySchema } from '../../../packages/plugins/loops/contract/money-recovery.ts';
import { continueMoneyRun, moneyPress } from '../../../packages/plugins/loops/app/lib/money-recovery.ts';
import { leaveMoneyStopped, moneySnoozeAt } from '../../../packages/plugins/loops/app/lib/money-snooze.ts';
import { moneyDaemon, TALK_FERRET, WITNESS_LEAD } from './daemon.ts';

const until = async <T>(read: () => Promise<T | undefined>, what: string): Promise<T> => {
  const end = Date.now() + 90_000;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() >= end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(250);
  }
};
const spec = (amount: number) =>
  `# Make spec\n\n## Goal\n\nKeep the invented file.\n\n## Approach\n\nRun the offline fake model.\n\n## Decisions\n\nKeep all uncommitted work.\n\n## Not doing\n\nNo provider calls.\n\n## Risk\n\nOnly a temporary home is used.\n\n## Done when\n\n- G1: the file is still there\n\n## Built check\n\n- run: true (proves G1)\n\n## Limits\n\n- money: $${amount}\n`;

async function main() {
  const w = await moneyDaemon();
  await w.withPath(async () => {
    try {
      const ok = async (method: string, path: string, body?: unknown) => {
        const answer = await w.call(method, path, body);
        assert(answer.status >= 200 && answer.status < 300, `${method} ${path}: ${answer.status} ${answer.text}`);
        return answer.json();
      };
      const person = async (method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
        const answer = await w.person(method, path, body, headers);
        assert(
          answer.status >= 200 && answer.status < 300,
          `device ${method} ${path}: ${answer.status} ${answer.text}`,
        );
        return answer.json();
      };
      const cardClient: Pick<PluginClient, 'call'> = {
        call: async <T>(
          route: string,
          options?: { params?: Readonly<Record<string, string>>; body?: unknown; headers?: Record<string, string> },
        ) => {
          const [method, template] = route.split(' ');
          assert(method !== undefined && template !== undefined);
          const path = template.replace(/:([A-Za-z]+)/gu, (_, key: string) =>
            encodeURIComponent(options?.params?.[key] ?? ''),
          );
          const answer = await w.person(method, path, options?.body, options?.headers);
          assert(answer.status >= 200 && answer.status < 300, `item ${route}: ${answer.status} ${answer.text}`);
          return answer.json() as T;
        },
      };
      const taskView = async (task: string) => {
        const answer = await ok('GET', `/v1/board/tasks/${task}`);
        return answer.task ?? answer;
      };
      const ferret = async (id: string) => {
        const answer = await ok('GET', `/v1/ferrets/${id}`);
        return answer.ferret ?? answer;
      };
      const usage = () => {
        const ports = w.daemon.host.plugins.get('usage')?.half?.provides as { usage?: UsageApi } | undefined;
        const provider = ports?.usage;
        assert(provider, 'the production Usage provider must be mounted');
        return provider;
      };
      const priced = async (ids: readonly string[], minimumMicros = 0) =>
        await until(async () => {
          const reads = [...(await usage().sessionSpend(ids)).values()];
          return reads.length === ids.length &&
            reads.every(row => row.status === 'read' && row.cost.unpricedCalls === 0) &&
            reads.reduce((sum, row) => sum + (row.status === 'read' ? row.cost.usdMicros : 0), 0) >= minimumMicros
            ? true
            : undefined;
        }, 'the ordinary background Usage reading before another start');
      const projectLimit = async (usd: number, whileHeld?: () => Promise<void>) => {
        const path = 'loop-projects/unfiled.yaml';
        const previous = (await ok('GET', '/v1/loop-settings/unfiled')).settings.usdPerDay;
        const before = await ok('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
        // A raise is written the way a person away from the machine writes it: the paired device is governed and holds no passkey
        // proof here, so the raise WAITS. (The machine's own admin token loosens at once, by design: docs/config-files.md.)
        const text = `usdPerDay: ${usd}\n`;
        const put =
          usd > previous
            ? await person('PUT', '/v1/config/file', { path, text, etag: before.etag })
            : await ok('PUT', '/v1/config/file', { path, text, etag: before.etag });
        const status = await ok('GET', '/v1/config/status');
        const pending = (status.pending ?? []).find((row: { path: string }) => row.path === path);
        if (usd > previous) {
          assert(
            pending,
            `raising the temporary project day limit must be held: previous=${previous} usd=${usd} files=${JSON.stringify((status.files ?? []).filter((row: { path: string }) => row.path === path))} pending=${JSON.stringify(status.pending ?? null)} put=${JSON.stringify(put)}`,
          );
          assert.equal(
            (await ok('GET', '/v1/loop-settings/unfiled')).settings.usdPerDay,
            previous,
            'the effective day limit must stay at its old amount before confirm',
          );
          await whileHeld?.();
        }
        // Existing config confirmation accepts the temporary admin token. This is not a person/passkey proof.
        if (pending !== undefined) await ok('POST', '/v1/config/confirm', { path, etag: pending.etag });
        assert.equal((await ok('GET', '/v1/loop-settings/unfiled')).settings.usdPerDay, usd);
        if (usd > previous)
          console.log(
            `   Project day raise $${previous} -> $${usd}: HELD at the old amount, then effective; confirmed at the machine, not by passkey.`,
          );
      };
      await w.confirmLogin();
      console.log('1. Real daemon, temporary home, offline fake model priced at $1 per million input tokens.');
      const made = await ok('POST', '/v1/board/tasks', {
        kind: 'feature',
        title: 'Money Walk',
        ask: { text: 'Stop this invented run at one dollar.', source: 'https://example.test/money-walk' },
        assignee: TALK_FERRET,
      });
      const task = made.task.id as string;
      const triage = {
        kind: 'make',
        size: 'small',
        risk: { level: 'low', tags: [] },
        emergency: false,
        assumptions: [],
        discovery: null,
        clarity: {
          goalUnclear: false,
          answers: {
            doneCheckable: true,
            placeKnown: true,
            approachKnown: true,
            inputsReachable: true,
            noBlockingUnknowns: true,
            easyToUndo: true,
          },
        },
      };
      await ok('POST', `/v1/board/tasks/${task}/triage`, { triage });
      await ok('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec', reason: 'Ready for the invented check.' });
      await ok('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec(1) });
      await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1, maxUsd: 1 });
      console.log(`2. ${task}: approved money: $1, below the usual $3; no passkey is needed.`);
      const workFile = join(w.work(), 'unfinished.txt');
      await writeFile(workFile, 'Uncommitted work must survive the stop.\n');
      const hash = async () =>
        createHash('sha256')
          .update(await readFile(workFile))
          .digest('hex');
      const before = await hash();
      const gitBranch = async () => {
        const child = Bun.spawn(['git', '-C', w.work(), 'branch', '--show-current'], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const branch = await new Response(child.stdout).text();
        assert.equal(await child.exited, 0);
        return branch.trim();
      };
      const branchBefore = await gitBranch();
      assert.equal(branchBefore, 'main');
      const start = async (generation: number) => {
        await ok('POST', `/v1/rounds/${task}/start`, {
          lead: TALK_FERRET,
          folder: w.work(),
          runtimes: { builder: 'claude-default', reviewers: ['other'] },
        });
        return await until(
          async () =>
            (
              await w.sql<{ ferret: string }>(
                `SELECT ferret FROM round_roles WHERE task = '${task}' AND generation = ${generation} AND role = 'builder'`,
              )
            )[0]?.ferret,
          `generation ${generation}'s live builder`,
        );
      };
      const waitStopped = async (
        generation: number,
        ids: readonly string[],
        spendAt: number,
        expectedMicros: number,
      ) => {
        let pricedAt: number | undefined;
        let markerAt: number | undefined;
        await until(async () => {
          const costs = [...(await usage().sessionSpend(ids)).values()];
          const sum = costs.reduce((n, row) => n + (row.status === 'read' ? row.cost.usdMicros : 0), 0);
          if (sum >= expectedMicros)
            pricedAt ??= Math.max(...costs.map(row => (row.status === 'read' ? (row.readAtMs ?? Date.now()) : 0)));
          const marker = (
            await w.sql<{ at: number }>(
              `SELECT s.at FROM round_money_stops s JOIN round_money_runs r ON r.stop_key=s.key WHERE r.task='${task}' AND r.generation=${generation}`,
            )
          )[0];
          if (marker !== undefined) markerAt ??= marker.at;
          if (markerAt === undefined) return undefined;
          const states = await Promise.all(ids.map(ferret));
          return states.every(row => row.state === 'stopped') ? true : undefined;
        }, `generation ${generation}'s money stop of every member`);
        const stoppedAt = Date.now();
        assert(pricedAt !== undefined, 'Usage must report the whole priced spend');
        assert(markerAt !== undefined, 'A durable stop must precede the stopped members');
        console.log(
          `   Timing: ${(pricedAt - spendAt) / 1000}s until the whole priced Usage reading began (including its 10s recheck wait); ${(markerAt - pricedAt) / 1000}s from that reading to the durable stop on the natural 15s clock; ${(stoppedAt - markerAt) / 1000}s from the stop decision to observing all members stopped. Total ${(stoppedAt - spendAt) / 1000}s (250ms stop polling resolution).`,
        );
        assert.equal(await hash(), before);
        assert.equal(await gitBranch(), branchBefore);
      };
      const builder = await start(1);
      const stampPath = join(w.daemon.home, 'state/ferrets', builder, 'loop-run.json');
      assert.equal(JSON.parse(await readFile(stampPath, 'utf8')).state, 'active');
      await w.appendSpend(builder, 0); // A real, priced zero-token offline request; absence is never treated as $0.
      await priced([builder]);
      const helperMade = await ok('POST', '/v1/ferrets', {
        folder: w.work(),
        parent: builder,
        runtime: 'claude-default',
      });
      const helper = (helperMade.ferret?.id ?? helperMade.id) as string;
      assert(helper, 'the helper must have an id');
      await until(async () => ((await ferret(helper)).state !== 'starting' ? true : undefined), 'the live helper');
      await w.appendSpend(helper, 0);
      await priced([builder, helper]);
      await ok('POST', `/v1/ferrets/${helper}/stop?how=now`, {
        reason: 'Prepare the persisted queued-start restart fixture.',
      });
      // Observe the real method before the host binds its read-only provider; every answer still comes from that method.
      const admit = MoneyService.prototype.admit;
      const asked: string[] = [];
      MoneyService.prototype.admit = async function (input) {
        asked.push(input.ferret);
        return await admit.call(this, input);
      };
      try {
        await w.restart(async () => {
          const folder = join(w.daemon.home, 'state/ferrets', helper);
          const recordPath = join(folder, 'ferret.json');
          const held = JSON.parse(await readFile(recordPath, 'utf8'));
          await writeFile(
            recordPath,
            JSON.stringify({ ...held, state: 'starting', stateAt: new Date().toISOString() }),
            { mode: 0o600 },
          );
          await writeFile(
            join(folder, 'start-queue.json'),
            JSON.stringify({
              format: 1,
              since: new Date().toISOString(),
              waitingFor: 'memory',
              name: held.name,
              origin: { kind: 'agent', ferret: builder },
              request: { folder: w.work(), parent: builder, by: 'ferret', runtime: 'claude-default' },
            }),
            { mode: 0o600 },
          );
          await rm(stampPath);
          await rm(join(folder, 'loop-run.json'));
        });
        const moneyDoor = w.daemon.host.hooks.provider(LoopStart, 'loops');
        assert(moneyDoor !== 'unavailable', 'the real money provider must be mounted');
        assert.equal(JSON.parse(await readFile(stampPath, 'utf8')).state, 'active');
        assert.equal(
          JSON.parse(await readFile(join(w.daemon.home, 'state/ferrets', helper, 'loop-run.json'), 'utf8')).state,
          'active',
        );
        await until(
          async () => (['working', 'waiting', 'idle'].includes((await ferret(helper)).state) ? true : undefined),
          'the persisted queued helper to launch after repair',
        );
        assert(asked.includes(helper), 'the real queued launch must ask the real Loops provider');
      } finally {
        MoneyService.prototype.admit = admit;
      }
      await w.appendSpend(helper, 0);
      await priced([builder, helper]);
      console.log(
        '   Restart repaired the root and queued helper stamps before listening; the real start-queue job then released the helper through the money door.',
      );
      const witnessMade = await ok('POST', '/v1/board/tasks', {
        kind: 'feature',
        title: 'Shared Day Witness',
        ask: { text: 'Show two real runs share the day limit.', source: 'https://example.test/money-walk-two' },
        assignee: WITNESS_LEAD,
      });
      const witness = witnessMade.task.id as string;
      await ok('POST', `/v1/board/tasks/${witness}/triage`, { triage });
      await ok('POST', `/v1/board/tasks/${witness}/stage`, {
        stage: 'spec',
        reason: 'Ready for the shared day check.',
      });
      await ok('PUT', `/v1/board/tasks/${witness}/spec`, { markdown: spec(1) });
      await ok('POST', `/v1/board/tasks/${witness}/spec/approve`, { version: 1, maxUsd: 1 });
      await ok('POST', `/v1/rounds/${witness}/start`, {
        lead: WITNESS_LEAD,
        folder: w.work(),
        runtimes: { builder: 'claude-default', reviewers: ['other'] },
      });
      const witnessBuilder = await until(
        async () =>
          (
            await w.sql<{ ferret: string }>(`SELECT ferret FROM round_roles WHERE task='${witness}' AND role='builder'`)
          )[0]?.ferret,
        'the second run’s builder',
      );
      await w.appendSpend(witnessBuilder, 0);
      await priced([witnessBuilder]);
      console.log('3. Real rounds started a builder; a second live member is its helper. Both carry the run stamp.');
      const spendAt = Date.now();
      await w.appendSpend(builder, 1_000_000);
      await w.appendSpend(helper, 120_000);
      await waitStopped(1, [builder, helper], spendAt, 1_120_000);
      const item = await until(
        async () => (await w.items()).find(row => row.why.includes('Used $1.12. The spec allows $1.00.')),
        'the owner money item',
      );
      assert(item.why.includes('Used $1.12. The spec allows $1.00.'), item.why);
      assert(item.context.includes(w.work()));
      console.log(`4. A${item.id}: ${item.why} Builder AND helper stopped; saved file is unchanged.`);
      assert.notEqual(
        (await ferret(witnessBuilder)).state,
        'stopped',
        'the spec stop must leave the other run working',
      );
      const refused = await w.call('POST', '/v1/ferrets', {
        folder: w.work(),
        parent: builder,
        runtime: 'claude-default',
      });
      assert(refused.status >= 400 && /money|\$1.12/u.test(refused.text), refused.text);
      await w.restart(async () => {
        await rm(stampPath);
      });
      assert.equal(JSON.parse(await readFile(stampPath, 'utf8')).state, 'active');
      const resumed = await w.call('POST', `/v1/ferrets/${builder}/resume`, {});
      assert(resumed.status >= 400 && /money|\$1.12/u.test(resumed.text), resumed.text);
      console.log(
        '5. Restart repaired a missing member stamp before the listener served; the immediate resume is still refused.',
      );
      const askId = `A${item.id}`;
      const snoozeUntil = moneySnoozeAt(Date.now());
      await leaveMoneyStopped(cardClient, askId, snoozeUntil, 'walk-leave-stopped');
      const parked = await person('GET', `/v1/agenda/asks/${askId}`);
      assert.equal(parked.state, 'open');
      assert.equal(parked.waiting, 'snoozed');
      assert.equal(parked.snoozedUntil, new Date(snoozeUntil).toISOString());
      assert.equal((await w.items()).length, 1);
      assert.equal((await ferret(builder)).state, 'stopped');
      await person(
        'POST',
        '/v1/machine/agenda',
        { action: 'unsnooze', id: askId },
        { 'x-fy-request-id': 'walk-unsnooze-stopped' },
      );
      const returned = await person('GET', `/v1/agenda/asks/${askId}`);
      assert.equal(returned.raiseKey, parked.raiseKey);
      assert.equal(returned.state, 'open');
      assert.notEqual(returned.waiting, 'snoozed');
      console.log(
        '   Leave it stopped uses the same Agenda snooze at 9 AM: one open item, no launch or allowance. The existing unsnooze returns that same item.',
      );
      for (const phase of [
        { version: 2, amount: 2, limit: 1.6, spend: 550_000 },
        { version: 3, amount: 3, limit: 2.5, spend: 900_000 },
      ]) {
        // Keep this proof below the usual amount; tightening the temporary day setting comes after its approved start.
        if (phase.version === 3) await projectLimit(4);
        // The Board's hold follows the stop through its outbox (a look every 15 s): wait for it, and say how long it took.
        const holdSince = Date.now();
        const held = await until(
          async () => {
            const view = await taskView(task);
            return view.work.ownerHold?.ask === undefined ? undefined : view;
          },
          `the stopped task's owner hold (generation ${phase.version - 1})`,
        );
        console.log(
          `   The owner hold of generation ${phase.version - 1} stood ${((Date.now() - holdSince) / 1000).toFixed(1)} s after it was first looked for.`,
        );
        await ok('POST', `/v1/board/tasks/${task}/hold`, { ask: held.work.ownerHold.ask, choice: 'new-spec' });
        await ok('POST', `/v1/board/tasks/${task}/supersede`, {
          words: 'Allow another invented generation while preserving day spend.',
          markdown: spec(phase.amount),
        });
        await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: phase.version, maxUsd: phase.amount });
        const key = (
          await w.sql<{ stop_key: string }>(
            `SELECT stop_key FROM round_money_runs WHERE task='${task}' AND generation=${phase.version - 1}`,
          )
        )[0]?.stop_key;
        assert(key, 'the preceding generation must have its durable stop');
        const choice = await until(async () => {
          const recovery = MoneyRecoverySchema.parse(
            await person('GET', `/v1/rounds/money-stops/${encodeURIComponent(key)}`),
          );
          const current = recovery.runs.find(run => run.task === task);
          return current?.money?.allowAvailable === true && current.continuation?.kind === 'start'
            ? current
            : undefined;
        }, 'the item to offer its real paired-device recovery after Usage has reread the restarted home');
        if (phase.version === 2)
          assert.equal(choice.money?.leftUsd, 0.88, 'the item must report the true new-run capacity');
        const press = moneyPress(choice, 'Keep the invented work and start the approved generation.');
        assert.equal(
          await continueMoneyRun(cardClient, press, async () => {
            if (phase.version !== 2) return;
            const old = await w.call('POST', `/v1/ferrets/${builder}/resume`, {});
            assert(old.status >= 400 && old.text.includes('More money is allowed. Choose More rounds'), old.text);
          }),
          'started',
        );
        const nextBuilder = await until(
          async () =>
            (
              await w.sql<{ ferret: string }>(
                `SELECT ferret FROM round_roles WHERE task='${task}' AND generation=${phase.version} AND role='builder'`,
              )
            )[0]?.ferret,
          `generation ${phase.version}'s item-started builder`,
        );
        if (phase.version === 2)
          console.log(
            '   New spec $2 approved, then the item’s paired-device allow + start: $0.88 remains after today’s earlier $1.12.',
          );
        if (phase.version === 3) await projectLimit(phase.limit);
        const nextSpendAt = Date.now();
        await w.appendSpend(nextBuilder, phase.spend);
        if (phase.version === 2) {
          await priced([nextBuilder], phase.spend);
          assert.equal(
            (await w.sql<{ state: string }>(`SELECT state FROM round_runs WHERE task='${task}' AND generation=2`))[0]
              ?.state,
            'active',
            '$1.67 is still below the new spec’s $2 task-day amount',
          );
          await projectLimit(phase.limit);
        }
        await waitStopped(
          phase.version,
          phase.version === 2 ? [nextBuilder, witnessBuilder] : [nextBuilder],
          nextSpendAt,
          phase.spend,
        );
        const dayStops = await w.sql<{ key: string }>("SELECT key FROM round_money_stops WHERE scope='project-day'");
        assert.equal(dayStops.length, phase.version - 1);
        assert.equal(new Set(dayStops.map(row => row.key)).size, dayStops.length);
        await until(
          async () => ((await w.items()).length >= phase.version ? true : undefined),
          'the distinct stop item',
        );
        if (phase.version === 2) {
          const shared = (await w.items()).find(row => row.why.includes('This project used'));
          assert(
            shared?.context.includes(task) && shared.context.includes(witness),
            'one project item must name both affected runs',
          );
          console.log('   The project day stop reached both simultaneous runs and names both tasks in one item.');
        }
        console.log(
          `${phase.version + 4}. Project day limit $${phase.limit.toFixed(2)} reached in generation ${phase.version}; ${dayStops.length} distinct project-day stops and ${phase.version} money items today. Earlier spend still counts.`,
        );
      }
      assert.equal(await hash(), before);
      assert.equal(await gitBranch(), branchBefore);
      // 9-11: a held raise with a running run, a changed spec with a live builder, the Board answered before the money.
      const extraTask = async (title: string, maxUsd: number) => {
        const created = await ok('POST', '/v1/board/tasks', {
          kind: 'feature',
          title,
          ask: { text: `Invented check: ${title}.`, source: 'https://example.test/money-walk-extra' },
          assignee: WITNESS_LEAD,
        });
        const id = created.task.id as string;
        await ok('POST', `/v1/board/tasks/${id}/triage`, { triage });
        await ok('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec', reason: 'Ready for the invented check.' });
        await ok('PUT', `/v1/board/tasks/${id}/spec`, { markdown: spec(maxUsd) });
        await ok('POST', `/v1/board/tasks/${id}/spec/approve`, { version: 1, maxUsd });
        return id;
      };
      const startExtra = async (id: string) => {
        const body = {
          lead: WITNESS_LEAD,
          folder: w.work(),
          runtimes: { builder: 'claude-default', reviewers: ['other'] },
        };
        return { body, send: async () => await w.call('POST', `/v1/rounds/${id}/start`, body) };
      };
      const builderOf = async (id: string, generation = 1) =>
        await until(
          async () =>
            (
              await w.sql<{ ferret: string }>(
                `SELECT ferret FROM round_roles WHERE task = '${id}' AND generation = ${generation} AND role = 'builder'`,
              )
            )[0]?.ferret,
          `${id}'s generation ${generation} builder`,
        );
      const runStateOf = async (id: string, generation = 1) =>
        (
          await w.sql<{ state: string }>(
            `SELECT state FROM round_runs WHERE task = '${id}' AND generation = ${generation}`,
          )
        )[0]?.state;
      // EVERY member of the day has its spend read before another task starts (not only the builders: a helper or reviewer of an earlier step
      // that Usage has not read yet makes the door say 'unknown, passes' and the one ask of the next step is refused: found in step 9).
      {
        const everyone = (await w.sql<{ ferret: string }>('SELECT DISTINCT ferret FROM round_money_members')).map(
          row => row.ferret,
        );
        const began = Date.now();
        let unread: string[] = everyone;
        while (unread.length > 0 && Date.now() - began < 60_000) {
          const reads = await usage().sessionSpend(everyone);
          unread = everyone.filter(id => reads.get(id)?.status !== 'read');
          if (unread.length > 0) await new Promise(resolve => setTimeout(resolve, 500));
        }
        console.log(
          `   Before step 9: ${everyone.length} members of the day, ${unread.length} still unread after ${Date.now() - began} ms (ferrets that never launched have no transcript to read).`,
        );
      }
      const held = await extraTask('Held Raise Witness', 1);
      const heldStart = await startExtra(held);
      const dayBefore = (await ok('GET', '/v1/loop-settings/unfiled')).settings.usdPerDay as number;
      const refusedDay = await heldStart.send();
      assert(refusedDay.status >= 400 && /day|limit|\$/iu.test(refusedDay.text), refusedDay.text);
      // Step 9 is timed: every line says when the yes came, when the limit was in effect, and each answer of the start (never one single try).
      const stamp = (label: string) => console.log(`   9t ${new Date().toISOString().slice(11, 23)} ${label}`);
      await projectLimit(4, async () => {
        const stillRefused = await heldStart.send();
        assert(stillRefused.status >= 400, 'a raise that is still held must not allow the start');
        stamp(`held raise: start refused (${stillRefused.status})`);
      });
      stamp('the yes was given and the setting reads 4 (projectLimit returned)');
      assert.equal((await ok('GET', '/v1/loop-settings/unfiled')).settings.usdPerDay, 4);
      stamp('the effective day limit reads 4');
      const confirmedAt = Date.now();
      let afterConfirm = await heldStart.send();
      let attempts = 1;
      stamp(`start answer 1: ${afterConfirm.status} ${afterConfirm.text.slice(0, 220)}`);
      if (afterConfirm.status >= 300) {
        stamp(
          `money state of ${held}: ${JSON.stringify(await ok('GET', `/v1/rounds/${held}/money`).catch((error: unknown) => String(error))).slice(0, 700)}`,
        );
        stamp(
          `the day's members: ${JSON.stringify(await w.sql('SELECT ferret, task, generation, pending, final_usd_micros FROM round_money_members').catch(() => []))}`.slice(
            0,
            900,
          ),
        );
      }
      while (afterConfirm.status >= 300 && Date.now() - confirmedAt < 120_000) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        afterConfirm = await heldStart.send();
        attempts += 1;
        stamp(`start answer ${attempts}: ${afterConfirm.status} ${afterConfirm.text.slice(0, 160)}`);
      }
      console.log(
        `   9. the start was accepted after ${attempts} answer(s), ${Date.now() - confirmedAt} ms after the confirm`,
      );
      assert(
        afterConfirm.status < 300,
        `after the confirm the raised day limit lets the run start: ${afterConfirm.status} ${afterConfirm.text}`,
      );
      const liveBuilder = await builderOf(held).catch(async error => {
        for (const table of ['round_runs', 'round_roles', 'round_money_runs', 'round_money_members'])
          console.error(table, JSON.stringify(await w.sql(`SELECT * FROM ${table} WHERE task = '${held}'`)));
        console.error(
          'ferrets',
          JSON.stringify(
            (await ok('GET', '/v1/ferrets')).ferrets?.map((row: { id: string; state: string; loopRun?: unknown }) => [
              row.id,
              row.state,
              row.loopRun,
            ]),
          ),
        );
        const page = (await w.call('GET', `/v1/ferrets/${WITNESS_LEAD}/sends`)).text;
        const at = page.indexOf(`round:${held}:g1:1:v0:refused`);
        console.error('refusal', at < 0 ? 'not in the ledger page' : page.slice(Math.max(0, at - 200), at + 1200));
        throw error;
      });
      await w.appendSpend(liveBuilder, 0);
      await priced([liveBuilder]);
      await w.appendSpend(liveBuilder, 300_000);
      await priced([liveBuilder], 300_000);
      await Bun.sleep(36_000); // more than two natural 15 s looks
      assert.equal(await runStateOf(held), 'active');
      assert.notEqual((await ferret(liveBuilder)).state, 'stopped');
      console.log(
        `9. Day limit raise ${dayBefore} -> $4: the start stayed refused while the raise was HELD, then worked after the confirm; the running builder passed the old ${dayBefore} day amount and was still working after 36 s (two natural looks).`,
      );
      const stopsBefore = (await w.sql<{ n: number }>('SELECT count(*) AS n FROM round_money_stops'))[0]?.n ?? 0;
      await ok('POST', `/v1/board/tasks/${held}/supersede`, {
        words: 'Change the invented spec while its builder is live.',
        markdown: `${spec(1)}\nOne more invented line.\n`,
      });
      await ok('POST', `/v1/board/tasks/${held}/spec/approve`, { version: 2, maxUsd: 1 });
      await until(
        async () => ((await runStateOf(held)) !== 'active' ? true : undefined),
        'the changed-spec run to end',
      );
      await until(
        async () => ((await ferret(liveBuilder)).state === 'stopped' ? true : undefined),
        'the live builder of the changed-spec run to be stopped',
      );
      assert.equal(
        (await w.sql<{ n: number }>('SELECT count(*) AS n FROM round_money_stops'))[0]?.n ?? 0,
        stopsBefore,
        'a changed spec takes the original end path: no money hold',
      );
      console.log(
        `10. Spec replaced and approved again while its builder was live: run state ${String(await runStateOf(held))}, builder stopped, no money stop was recorded for it.`,
      );
      await priced([liveBuilder]); // the stopped builder's spend is read before another task may start
      await projectLimit(40);
      const answered = await extraTask('Board Answer First', 1);
      const answeredStart = await startExtra(answered);
      const answeredFirst = await answeredStart.send();
      assert(answeredFirst.status < 300, `${answeredFirst.status} ${answeredFirst.text}`);
      const answeredBuilder = await builderOf(answered);
      await w.appendSpend(answeredBuilder, 0);
      await priced([answeredBuilder]);
      const itemsBefore = new Set((await w.items()).map(row => row.id));
      await w.appendSpend(answeredBuilder, 1_100_000);
      const answeredItem = await until(
        async () => (await w.items()).find(row => !itemsBefore.has(row.id) && row.context.includes(answered)),
        'the money item of the task whose Board answer comes first',
      );
      await until(
        async () => ((await ferret(answeredBuilder)).state === 'stopped' ? true : undefined),
        'the money stop of the builder',
      );
      const answeredHold = await until(
        async () => ((await taskView(answered)).work.ownerHold?.ask as string | undefined) ?? undefined,
        'the stopped task to have its owner hold',
      );
      await ok('POST', `/v1/board/tasks/${answered}/hold`, {
        ask: answeredHold,
        choice: 'more-rounds',
        words: 'Keep going on the same spec.',
      });
      const stopKey = (
        await w.sql<{ stop_key: string }>(
          `SELECT stop_key FROM round_money_runs WHERE task = '${answered}' AND generation = 1`,
        )
      )[0]?.stop_key;
      assert(stopKey, 'the run keeps its durable money stop');
      const afterBoard = MoneyRecoverySchema.parse(
        await person('GET', `/v1/rounds/money-stops/${encodeURIComponent(stopKey)}`),
      );
      assert(
        (await w.items()).some(row => row.id === answeredItem.id),
        'More rounds on the Board alone must not close the money item',
      );
      const stillHeld = afterBoard.runs.find(run => run.task === answered);
      assert.equal(stillHeld?.state, 'held');
      const directStart = await (await startExtra(answered)).send();
      assert(directStart.status >= 400 && /money|\$/u.test(directStart.text), directStart.text);
      console.log(
        `11. Board More rounds answered before any money: item A${answeredItem.id} stays open, the run is still money-held (${stillHeld?.sentence ?? 'no sentence'}), and a direct start is refused: ${directStart.text.slice(0, 120)}`,
      );
      // 12 (T1): the owner's Go on on a stalled task: the lead must be told to start the rounds again.
      const goOn = await extraTask('Go On Witness', 3);
      await priced([answeredBuilder]); // its spend is read before another task may start
      const goOnFirst = await (await startExtra(goOn)).send();
      assert(
        goOnFirst.status < 300,
        `the Go on witness starts under the raised day limit: ${goOnFirst.status} ${goOnFirst.text}`,
      );
      const goOnBuilder = await builderOf(goOn);
      await w.appendSpend(goOnBuilder, 0);
      await priced([goOnBuilder]);
      await projectLimit(0.01); // tightening is at once: today's spend is already above it, so the day limit stops the run
      await until(
        async () => ((await ferret(goOnBuilder)).state === 'stopped' ? true : undefined),
        'the day stop of the Go on witness',
      );
      await until(
        async () => ((await taskView(goOn)).work.ownerHold?.ask === undefined ? undefined : true),
        'the stopped Go on witness to have its owner hold',
      );
      await projectLimit(40);
      const goOnKey = (
        await w.sql<{ stop_key: string }>(
          `SELECT stop_key FROM round_money_runs WHERE task = '${goOn}' AND generation = 1`,
        )
      )[0]?.stop_key;
      assert(goOnKey, 'the Go on witness keeps its durable money stop');
      const goOnChoice = await until(async () => {
        const recovery = MoneyRecoverySchema.parse(
          await person('GET', `/v1/rounds/money-stops/${encodeURIComponent(goOnKey)}`),
        );
        const current = recovery.runs.find(run => run.task === goOn);
        return current?.money?.allowAvailable === true && current.continuation?.kind === 'hold' ? current : undefined;
      }, 'the Go on witness to offer its held-task continuation');
      await continueMoneyRun(cardClient, moneyPress(goOnChoice, 'Go on with the invented work.'));
      const goOnSend = `loops.money-ended:${goOn}:g1:work:${WITNESS_LEAD}`;
      const goOnSent = await until(async () => {
        const page = await w.call('GET', `/v1/ferrets/${WITNESS_LEAD}/sends`);
        return page.text.includes(goOnSend) ? page.text : undefined;
      }, `the lead's conversation to hold ${goOnSend}`);
      assert.equal(await runStateOf(goOn, 2), undefined, 'the lead starts the rounds again, not the app');
      console.log(
        `12. Go on on the stalled ${goOn}: the money was allowed and the Board moved the task back to work, then the lead was told to start again (send ${goOnSend}); no run was started by anything else. The ledger page ${goOnSent.includes(`round start ${goOn}`) ? 'carries' : 'does not carry'} the words.`,
      );
      // 12b (W-2): the lead has ENDED before the owner presses Go on. A message from Loops never starts a stopped ferret (Mailbox keeps it
      // quiet), so the stop stays a stop and the card must SAY so, before and after the press, instead of "Sent. The lead starts the rounds".
      const endedOn = await extraTask('Ended Lead Witness', 3);
      await priced([goOnBuilder]);
      const endedFirst = await (await startExtra(endedOn)).send();
      assert(endedFirst.status < 300, `the ended-lead witness starts: ${endedFirst.status} ${endedFirst.text}`);
      const endedBuilder = await builderOf(endedOn);
      await w.appendSpend(endedBuilder, 0);
      await priced([endedBuilder]);
      await projectLimit(0.01);
      await until(
        async () => ((await ferret(endedBuilder)).state === 'stopped' ? true : undefined),
        'the day stop of the ended-lead witness',
      );
      await until(
        async () => ((await taskView(endedOn)).work.ownerHold?.ask === undefined ? undefined : true),
        'the ended-lead witness to have its owner hold',
      );
      await projectLimit(40);
      await ok('POST', `/v1/ferrets/${WITNESS_LEAD}/stop?how=now`, {
        reason: 'The lead ends before the owner answers.',
      });
      await until(
        async () => ((await ferret(WITNESS_LEAD)).state === 'stopped' ? true : undefined),
        'the witness lead to have ended',
      );
      const endedKey = (
        await w.sql<{ stop_key: string }>(
          `SELECT stop_key FROM round_money_runs WHERE task = '${endedOn}' AND generation = 1`,
        )
      )[0]?.stop_key;
      assert(endedKey, 'the ended-lead witness keeps its durable money stop');
      const endedChoice = await until(async () => {
        const recovery = MoneyRecoverySchema.parse(
          await person('GET', `/v1/rounds/money-stops/${encodeURIComponent(endedKey)}`),
        );
        const current = recovery.runs.find(run => run.task === endedOn);
        return current?.money?.allowAvailable === true && current.continuation?.kind === 'hold' ? current : undefined;
      }, 'the ended-lead witness to offer its held-task continuation');
      await continueMoneyRun(cardClient, moneyPress(endedChoice, 'Go on with the invented work.'));
      const endedSend = `loops.money-ended:${endedOn}:g1:work:${WITNESS_LEAD}`;
      await new Promise(resolve => setTimeout(resolve, 25_000));
      const endedPage = (await w.call('GET', `/v1/ferrets/${WITNESS_LEAD}/sends`)).text;
      const endedAt = endedPage.indexOf(endedSend);
      console.log(
        `12b. lead ended, Go on pressed: ${endedAt < 0 ? 'the lead holds NO such send' : endedPage.slice(Math.max(0, endedAt - 120), endedAt + 700).replace(/\s+/gu, ' ')}`,
      );
      assert.equal(endedChoice.lead?.ended, true, 'before the press the recovery says that the lead has ended');
      const after = MoneyRecoverySchema.parse(
        await person('GET', `/v1/rounds/money-stops/${encodeURIComponent(endedKey)}`),
      ).runs.find(run => run.task === endedOn);
      // The stop is answered after the press: its recovery has nothing left to say; the press itself said who to write to (card words).
      assert.equal(after?.state, 'answered', 'after the press the stop is answered');
      assert(endedAt < 0, 'a message from Loops did not start the ended lead');
      assert.equal((await ferret(WITNESS_LEAD)).state, 'stopped', 'the lead is still ended after the press');
      // Somebody writes to the lead: that starts it, and the same send id from Loops then arrives by itself.
      const woke = await w.call('POST', `/v1/ferrets/${WITNESS_LEAD}/send`, {
        message: 'Please start the invented rounds again.',
      });
      console.log(`12b. a person writes to the ended lead: ${woke.status}`);
      assert(woke.status < 300, `writing to the ended lead: ${woke.status} ${woke.text}`);
      const arrived = await until(async () => {
        const page = await w.call('GET', `/v1/ferrets/${WITNESS_LEAD}/sends`);
        return page.text.includes(endedSend) ? page.text : undefined;
      }, `the lead's conversation to hold ${endedSend} once the lead was started`);
      console.log(
        `12b. the same send id arrived by itself after the lead was started (${arrived.length} bytes of ledger)`,
      );
      const outsideMade = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
      const outside = outsideMade.id as string;
      await until(
        async () => ((await ferret(outside)).state !== 'starting' ? true : undefined),
        'the ordinary outside ferret',
      );
      await assert.rejects(readFile(join(w.daemon.home, 'state/ferrets', outside, 'loop-run.json')));
      const budgets = await ok('GET', '/v1/usage/budgets');
      await ok('PATCH', '/v1/usage/budget', { login: 'talk', budget: { daily: { hard: 2.7 } }, etag: budgets.etag });
      await w.appendSpend(outside, 200_000);
      await until(
        async () => ((await ferret(outside)).state === 'stopped' ? true : undefined),
        'the independent login hard budget to stop the outside ferret',
      );
      assert.equal(
        (
          await w.sql<{ count: number }>(`SELECT count(*) AS count FROM round_money_members WHERE ferret='${outside}'`)
        )[0]?.count,
        0,
      );
      const budgetHeld = await w.call('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
      assert(budgetHeld.status >= 400 && /budget|\$2.7/u.test(budgetHeld.text), budgetHeld.text);
      console.log(
        '8. The independent login hard budget stopped an outside ferret at the login limit; it has no run stamp or membership, and another ordinary start is refused.',
      );
      console.log(
        'PASS: approval → natural clock → builder + helper stopped → restart repair/refusal → raise + allow → new generation → second day stop and second day item.',
      );
    } catch (error) {
      console.error(w.daemon.diagnose());
      throw error;
    } finally {
      await w.stop();
    }
  });
}
let exitCode = 0;
try {
  await main();
} catch (error) {
  console.error(error);
  exitCode = 1;
}
// The bare real-daemon rig also retains Asks/Loops DB workers after awaited stop,
// without any money step. Exit only AFTER all checks and awaited cleanup (Sky's decision).
process.exit(exitCode);
