// Proof-only (never part of the PR): applies ONE edit at a time to the reconciler, runs the board work suites, reverts.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const B = 'packages/plugins/board';
const C = `${B}/daemon/lib/work/reconciler.ts`;
const I = `${B}/daemon/lib/work/intent.ts`;
const W = `${B}/daemon/work-wiring.ts`;
const SCH = `${B}/daemon/lib/work/scheduler.ts`;
const TO = `${B}/daemon/lib/work/to-scheduler.ts`;
const SUITES = ['intent-model', 'intent', 'reconciler', 'deadline'].map(n => `tests/unit/work/${n}.test.ts`);
const run = (file: string): string => {
  const r = spawnSync('bun', ['test', '--timeout', '120000', file], { cwd: B, encoding: 'utf8' });
  const out = `${r.stdout}${r.stderr}`;
  const pass = /(\d+) pass/.exec(out)?.[1] ?? '?';
  const fail = /(\d+) fail/.exec(out)?.[1] ?? '?';
  const failed = out.split('\n').filter(l => l.startsWith('(fail)')).slice(0, 3).map(l => `      ${l.slice(0, 200)}`);
  return `  ${file.split('/').pop()} rc=${r.status} pass=${pass} fail=${fail}${failed.length ? `\n${failed.join('\n')}` : ''}`;
};
const mut = (name: string, file: string, from: string, to: string): void => {
  const original = readFileSync(file, 'utf8');
  console.log(`=== MUTATION ${name}`);
  if (!original.includes(from)) return void console.log(`NOT APPLIED: ${name}`);
  writeFileSync(file, original.replace(from, () => to));
  for (const suite of SUITES) console.log(run(suite));
  writeFileSync(file, original);
};
if (process.argv[2] !== 'only-mutations') {
  console.log('=== WORK UNIT (all)');
  const r = spawnSync('bun', ['test', '--timeout', '120000', 'tests/unit/work/'], { cwd: B, encoding: 'utf8' });
  const out = `${r.stdout}${r.stderr}`;
  console.log(out.split('\n').filter(l => /^\s*\d+ (pass|fail)|^Ran|^\(fail\)/.test(l)).join('\n'));
}
mut('R1 release drops the switch re-read', C, "    if (!this.ports.enabled()) return 'held';\n", '');
mut('R2 admit drops the holder compare', C, '    if (holder !== undefined && fresh.assignee !== holder) return false;\n', '');
mut('R3a an order throw suppresses the helper stop', C, '      } catch (error) {\n        failure = error;\n      }', '      } catch (error) {\n        throw error;\n      }');
mut('R3b no order before the helper stop', C, 'if (isOrderedKind(task.work.kind) && this.ports.takers().length > 0) {\n      try {', 'if (false as boolean) {\n      try {');
mut('R4 resume paced after', C, "    if (!(await this.paced(task, intent))) return 'stop';\n    const resumed = await this.ports.ferrets.resume(lead, leadHandOver(task));", "    const resumed = await this.ports.ferrets.resume(lead, leadHandOver(task));\n    await this.paced(task, intent);");
mut('R5 no remember after the launch', C, '      await this.remember(task, intent, started.value);', '      void started.value;');
mut('R6 taken ignored', I, "  if (facts.taken === true && facts.ferret === 'live')", '  if (false as boolean)');
mut('R7 the lead is told while off', C, "      if (tell && !this.ports.enabled()) return 'stop';", '');
mut('R9a namedBy drops the open start recorded helper', C, "    if (task.work.intent.kind === 'start')\n      for (const each of task.work.helpers ?? []) if (each.key === task.work.intent.key) ferrets.add(each.ferret);", '');
mut('R9b namedBy names EVERY recorded helper (the old over-protection)', C, 'if (each.key === task.work.intent.key) ferrets.add(each.ferret);', 'ferrets.add(each.ferret);');
mut('R10 a held release closes the intent anyway', C, "if (intent.kind === 'continue' && (await this.release(task, intent, tally)) === 'held') return 'stop';", "if (intent.kind === 'continue') await this.release(task, intent, tally);");
mut('R11 order with finish=false returns stop', C, "      if (!finish) return 'again';", "      if (!finish) return 'stop';");
mut('R12 a taken start commits while off', I, "    return facts.switchOn ? { step: 'commit' } : holdOn('dispatch is off');\n  const moved", "    return { step: 'commit' };\n  const moved");
mut('R13 a helper stop failure is swallowed', C, '    if (failure !== undefined) throw failure;', '');
mut('N1 launch admitted without the drive-time holder', C, 'this.admit(task, intent, step, task.assignee)', 'this.admit(task, intent, step)');
mut('N2 admit reads the task before the carrier', C, "    if (step.step === 'send' || step.step === 'retry') {\n      const carrier = intent.ferret;\n      if (carrier === undefined || !(await this.ports.live()).has(carrier)) return false;\n      if (!(await this.ports.idleEverywhere(carrier, task.id))) return false;\n    }\n    const fresh = await this.ports.task(task.id);", "    const early = await this.ports.task(task.id);\n    if (step.step === 'send' || step.step === 'retry') {\n      const carrier = intent.ferret;\n      if (carrier === undefined || !(await this.ports.live()).has(carrier)) return false;\n      if (!(await this.ports.idleEverywhere(carrier, task.id))) return false;\n    }\n    const fresh = early;");
mut('N3 release does not re-read the task intent', C, "    if (held === undefined || held.id !== intent.id || held.outcome !== undefined || fresh.assignee === carrier)\n      return 'done';\n", '');
mut('N3b release stops a carrier given the very task', C, ' || fresh.assignee === carrier)', ')');
mut('N4 release does not re-read the task at all', C, "    const fresh = await this.ports.task(task.id);\n    if (fresh === undefined || !isWorkTask(fresh)) return 'done';\n    const held = fresh.work.intent;\n    if (held === undefined || held.id !== intent.id || held.outcome !== undefined || fresh.assignee === carrier)\n      return 'done';\n", '');
mut('N5 idleEverywhere reads the held tasks before the roles', W, "      if ((await readRoles(await liveRoster())).some(role => role.ferret === ferret)) return false;\n      const held = await needs.store.ferretPage([ferret], { limit: 100 });\n      return !held.cards.some(\n        task => task.assignee === ferret && task.id !== except && isWorkTask(task) && !idleHolder(task),\n      );", "      const held = await needs.store.ferretPage([ferret], { limit: 100 });\n      if (held.cards.some(task => task.assignee === ferret && task.id !== except && isWorkTask(task) && !idleHolder(task))) return false;\n      return !(await readRoles(await liveRoster())).some(role => role.ferret === ferret);");
mut('C1 the planner ignores the machine cap', SCH, "    [null, input.machine.maxRunning, 'machine'],\n", '');
mut('C2 a project cap of its own is ignored for the default', TO, '            maxRunning: projectMaxRunning(work, project),', '            maxRunning: work.capacity.defaultProject.maxRunning,');
mut('C3 the planner allows one start more than the project cap', SCH, '[card.project, project.maxRunning, \'project\'],', '[card.project, project.maxRunning + 1, \'project\'],');
console.log('=== DONE');
