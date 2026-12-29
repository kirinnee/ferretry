/** THROWAWAY. The voice cap on a real systemd with a small computer's memory: real planner, real kernel start, real host, real models. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bunSpawn } from '../packages/core/kernel/host/adapters/process.ts';
import { allowSlices } from '../packages/core/kernel/host/slices.ts';
import { CgroupFleetMemory, hostCgroupFacts, LimitsPlacement, SpawnCgroupCommands, VoiceRoomReader } from '../packages/plugins/terminals/daemon/adapters/cgroups/index.ts';
import { CgroupLaunchPlanner, EnforcementRuntime, probeEnforcement } from '../packages/plugins/terminals/daemon/lib/cgroups/index.ts';
import { resolveLimits, voiceLimits } from '../packages/plugins/terminals/daemon/lib/protocol/limits.ts';
import { ProcfsProcessTree } from '../packages/plugins/terminals/daemon/adapters/session/processes/process-tree.ts';
import { hostPlace } from '../packages/plugins/voice/daemon/adapters/host-place.ts';
import { VoiceHost, voiceHostCommand } from '../packages/plugins/voice/daemon/adapters/voice-host-client.ts';
import { RoomKeeper } from '../packages/plugins/voice/daemon/lib/room/room-keeper.ts';
import { SpeechEngine } from '../packages/plugins/voice/daemon/lib/engine/engine.ts';
import { KeywordEngine } from '../packages/plugins/voice/daemon/lib/engine/keyword-engine.ts';
import { DetectorEngine } from '../packages/plugins/voice/daemon/lib/engine/detector-engine.ts';
import { KEYWORD_LINES } from '../packages/plugins/voice/daemon/lib/stream/keyword-spotter.ts';
import { ReplyVoiceEngine } from '../packages/plugins/voice/daemon/lib/reply/engine.ts';
import { replyNativeThreads } from '../packages/plugins/voice/daemon/lib/reply/catalog.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../packages/plugins/voice/daemon/lib/google/catalog.ts';
import { DiskFiles, nativeFor } from '../packages/plugins/voice/tests/realworld/disk-files.ts';

const G = 2 ** 30;
const t0 = Date.now();
const say = (what: string, more: unknown = ''): void =>
  console.log(`WALK ${((Date.now() - t0) / 1000).toFixed(1)}s ${what}`, typeof more === 'string' ? more : JSON.stringify(more));
const gb = (n: number | undefined): string => (n === undefined ? '-' : `${(n / G).toFixed(2)}G`);
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const clock = { nowMs: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } } as never;
const managers = { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '', DBUS_SESSION_BUS_ADDRESS: `unix:path=${process.env.XDG_RUNTIME_DIR}/bus` };
const spawn = bunSpawn({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }, undefined, {}, {}, managers);
const sh = async (line: string): Promise<string> => (await spawn.run('bash', ['-c', line], { timeoutMs: 120_000, env: managers } as never)).stdout.trim();

const facts = await hostCgroupFacts();
const resolved = resolveLimits({}, { memoryCeilingBytes: facts.memoryCeilingBytes });
say('host', { ceiling: gb(facts.memoryCeilingBytes), source: facts.ceilingSource, cpus: facts.cpus, own: facts.ownCgroup });
say('edges', { soft: gb(resolved.fleet.memoryHigh as number), hard: gb(resolved.fleet.memoryMax as number), voice: gb(voiceLimits(facts).memoryMaxBytes), voiceCpus: voiceLimits(facts).cpus });
const commands = new SpawnCgroupCommands(spawn, (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
const enforcement = new EnforcementRuntime(async () => await probeEnforcement(facts, commands), () => Date.now());
const DRY = process.env.WALK_PART === 'dry';
if (!DRY) say('enforcement', await enforcement.refresh());
const manager = (facts.ownCgroup ?? '').split('/').slice(0, 4).join('/');
const FLEET = join('/sys/fs/cgroup', manager, 'ferretry_fleet.slice');
const VOICE = join(FLEET, 'ferretry_fleet-voice.slice');
const num = async (path: string): Promise<number | undefined> => { const v = (await readFile(path, 'utf8').catch(() => '')).trim(); return /^\d+$/.test(v) ? Number(v) : undefined; };
const event = async (path: string, name: string): Promise<string> => new RegExp(`^${name} (\\d+)$`, 'm').exec(await readFile(join(path, 'memory.events'), 'utf8').catch(() => ''))?.[1] ?? '-';
const picture = async (what: string): Promise<void> => {
  const stat = await readFile(join(FLEET, 'memory.stat'), 'utf8').catch(() => '');
  const of = (name: string): string => gb(Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0));
  say(`picture ${what}`, {
    fleet: gb(await num(join(FLEET, 'memory.current'))), soft: gb(await num(join(FLEET, 'memory.high'))), hard: gb(await num(join(FLEET, 'memory.max'))),
    anon: of('anon'), inactive: of('inactive_file'), active: of('active_file'), mapped: of('file_mapped'), slab: of('slab_reclaimable'),
    fleetHigh: await event(FLEET, 'high'), fleetKills: await event(FLEET, 'oom_kill'),
    voice: gb(await num(join(VOICE, 'memory.current'))), voicePeak: gb(await num(join(VOICE, 'memory.peak'))), voiceHard: gb(await num(join(VOICE, 'memory.max'))), voiceKills: await event(VOICE, 'oom_kill'),
    room: await room.read(host.pid).then(r => ({ ...r, bytes: gb(r.bytes) })),
  });
};
const fleet = new CgroupFleetMemory(facts);
let n = 0;
const planner = new CgroupLaunchPlanner({ limits: async () => (DRY ? { enabled: false } : {}), host: facts, commands, sessions: { facts: async () => ({}) }, enforcement, nonce: () => `w${process.pid}x${(n += 1)}`, warn: m => say('warn', m), fleetUse: async () => await fleet.use(), managerEnvironment: () => managers } as never);
const placement = new LimitsPlacement({ command: async (f, c) => await planner.command(f, c), voice: async () => await planner.voice(), voiceRoom: async pid => await room.read(pid) }, {} as never);
const room = new VoiceRoomReader({ host: facts, enforcement, limited: async () => true, tree: new ProcfsProcessTree(), daemonPid: process.pid });
const log = { info: (m: string, f?: unknown) => say(`log ${m}`, f), warn: (m: string, f?: unknown) => say(`WARN ${m}`, f) } as never;
const told: string[] = [];
const fenced = allowSlices('voice', ['voice'], spawn);
/** The second column: glibc keeps two stores instead of one per thread. */
let fewStores = false;
const host: VoiceHost = new VoiceHost({
  spawn: { start: (program: string, args: readonly string[], options: { env?: Record<string, string> }) => fenced.start(program, args, (fewStores ? { ...options, env: { ...options.env, MALLOC_ARENA_MAX: '2', MALLOC_TRIM_THRESHOLD_: '131072' } } : options) as never) } as never, clock, command: voiceHostCommand(), log, idleMs: 30_000,
  place: hostPlace(() => placement, log),
  ranOut: () => { say('THE SYSTEM ENDED VOICE'); keeper.endedForMemory(); told.push('ran out'); },
});
const keeper: RoomKeeper = new RoomKeeper({ room: async pid => await placement.voiceRoom(pid), hostPid: () => host.pid, end: sentence => { say('THE DAEMON ENDS VOICE', sentence); told.push('made room'); void host.letGo(); }, clock, log });
const http = { request: async (url: string, init?: RequestInit) => await fetch(url, init) };
const DIR = process.env.WALK_MODELS ?? '/tmp/models';
const choice = "google" as "google" | "google-small" | undefined;
/** While the need itself is measured nothing is refused and voice has no edge. */
let measuring = false;
const stopWords = (dir: string) => new KeywordEngine({ http, clock, engineFiles: new DiskFiles(join(DIR, dir)), files: new DiskFiles(join(DIR, `${dir}-kws`)), native: nativeFor(undefined), start: () => host.channel('speech', 'keyword spotter') as never, keywords: KEYWORD_LINES, enabled: () => true, log } as never);
const pauses = () => new DetectorEngine({ clock, start: () => host.channel('speech', 'voice detector') as never, log } as never);
const keywords = stopWords('speech'), keywords2 = stopWords('parakeet'), detector = pauses(), detector2 = pauses();
const speech = new SpeechEngine({
  http, files: new DiskFiles(join(DIR, 'speech')), native: nativeFor(undefined), clock, machine: () => 'walk', log,
  start: () => host.channel('speech', 'speech engine') as never,
  google: { target: googleTargetFor(process.platform, process.arch), model: GOOGLE_MODEL, small: { model: GOOGLE_SMALL_MODEL }, platform: `${process.platform}-${process.arch}` },
  startGoogle: () => host.channel('google', 'speech engine') as never,
  choice: () => choice,
  room: async m => (measuring ? () => undefined : await keeper.take(m)),
  keywords, detector,
});
/** The other hearing (Parakeet), measured only. */
const parakeet = new SpeechEngine({
  http, files: new DiskFiles(join(DIR, 'parakeet')), native: nativeFor(undefined), clock, machine: () => 'walk', log,
  start: () => host.channel('speech', 'speech engine') as never,
  keywords: keywords2, detector: detector2,
});
const reply = new ReplyVoiceEngine({
  http, files: new DiskFiles(join(DIR, 'reply')), native: { ...nativeFor(undefined), threads: () => replyNativeThreads(facts.cpus) }, clock, machine: () => 'walk', log,
  start: () => host.channel('reply', 'reply voice') as never,
  room: async m => (measuring ? () => undefined : await keeper.take(m)),
});
const ferrets: { name: string; pid: number }[] = [];
/** A made-up ferret: a shell line in its own slice, started by the real planner. */
const ferret = async (name: string, line: string): Promise<{ pid: number }> => {
  const began = Date.now();
  const argv = await planner.command(name, ['bash', '-c', line]);
  const child = Bun.spawn([...argv], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...managers }, stdout: 'ignore', stderr: 'inherit' });
  ferrets.push({ name, pid: child.pid });
  say(`ferret ${name} started, asked for ${Date.now() - began} ms`, String(child.pid));
  return { pid: child.pid };
};
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const everyone = (what: string): void => say(`ferrets alive ${what}`, ferrets.map(f => `${f.name}:${alive(f.pid)}`).join(' '));
const tryIt = async (what: string, run: () => Promise<unknown>): Promise<boolean> => {
  const began = Date.now();
  return await run().then(
    r => { say(`OK ${what} in ${Date.now() - began} ms`, String(typeof r === 'string' ? r : '')); return true; },
    (e: Error & { code?: string }) => { say(`NO ${what} after ${Date.now() - began} ms`, `${e.code ?? e.name}: ${e.message}`); return false; },
  );
};
const hog = (mb: number, seconds: number): string => `exec perl -e '$x="x"x(${mb}*1048576); sleep ${seconds}'`;
const clip = async (): Promise<Float32Array> => { const b = await readFile(join(import.meta.dir, '../packages/plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav')); const at = b.indexOf('data') + 8; const s = new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2))); return Float32Array.from(s, v => v / 32768); };
const hearBy = async (engine: SpeechEngine): Promise<string> => (await engine.transcribe(await clip())).text.slice(0, 60);
const hear = async (): Promise<string> => await hearBy(speech);

/** The highest of the group's whole use and of its own memory since `top` was last said, looked at five times a second. */
let topAll = 0, topOwn = 0;
setInterval(() => { if (!DRY) void (async () => { const all = await num(join(VOICE, 'memory.current')), own = Number(/^anon (\d+)$/m.exec(await readFile(join(VOICE, 'memory.stat'), 'utf8').catch(() => ''))?.[1] ?? 0); topAll = Math.max(topAll, all ?? 0); topOwn = Math.max(topOwn, own); })(); }, 200);
/** What voice's GROUP is charged (what the edge counts) beside what its process shows, and the highest point since the group began. */
const need = async (what: string): Promise<void> => {
  const stat = await readFile(join(VOICE, 'memory.stat'), 'utf8').catch(() => ''), status = host.pid === undefined ? '' : await readFile(`/proc/${host.pid}/status`, 'utf8').catch(() => '');
  const of = (name: string): string => `${Math.round(Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0) / 1e6)}`;
  const rss = (name: string): string => `${Math.round(Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm').exec(status)?.[1] ?? 0) * 1.024e-3)}`;
  const mb = (n: number | undefined): string => (n === undefined ? '-' : `${Math.round(n / 1e6)}`);
  say(`NEED MB ${what}`, { pid: host.pid, TOP: mb(topAll), TOPanon: mb(topOwn), group: mb(await num(join(VOICE, 'memory.current'))), peak: mb(await num(join(VOICE, 'memory.peak'))), anon: of('anon'), file: of('file'), mapped: of('file_mapped'), active: of('active_file'), inactive: of('inactive_file'), slab: of('slab_reclaimable'), shmem: of('shmem'), rss: rss('VmRSS'), rssTop: rss('VmHWM'), rssAnon: rss('RssAnon'), rssFile: rss('RssFile') });
  topAll = 0; topOwn = 0;
};
const part = process.env.WALK_PART ?? 'all';
if (part === 'orphan') { await tryIt('hearing', hear); say('HOST PID', String(host.pid)); await sleep(600_000); }

say('--- 1. install, each proof through the fence');
await speech.install(); await speech.settled(); say('speech', { state: (await speech.view()).state, runtime: (await speech.view()).runtime?.kind, failure: (await speech.view()).failure, test: (await speech.view()).selfTest });
await picture('after the hearing proof');
await reply.install(); await reply.settled(); say('reply', { state: (await reply.view()).state, failure: (await reply.view()).failure, test: (await reply.view()).selfTest });
await picture('after the speaking proof');
if (!DRY && (await reply.view()).runtime?.kind === 'wasm') { say('STOP: only the slow engines run here, so no number of it would count', { hearing: (await speech.view()).runtime, speaking: (await reply.view()).runtime }); process.exit(3); }

say('--- 1b. what voice really needs: no edge, three loads in one process, then the program leaves');
measuring = true;
await speech.unload(); await reply.unload(); await host.letGo(); await sleep(1_000);
const line = 'The three tests are green now, and the page opens in under a second on the small phone as well.';
measuring = true; await parakeet.install(); await parakeet.settled(); say('the other hearing', { state: (await parakeet.view()).state, test: (await parakeet.view()).selfTest }); await need('after its proof'); await parakeet.unload();
for (const [name, ears, stops] of [['GOOGLE', speech, keywords], ['PARAKEET', parakeet, keywords2]] as const) {
await host.letGo(); await sleep(1_500); say(`=== HEARING BY ${name}, with pause check and stop words`);
for (let load = 1; load <= 3; load += 1) {
  const began = Date.now();
  await tryIt(`load ${load}: hearing`, async () => await hearBy(ears));
  await tryIt('stop words loaded', async () => String((await stops.open()) !== undefined));
  if (!DRY) await sh('systemctl --user set-property --runtime ferretry_fleet-voice.slice MemoryMax=infinity');
  await need(`load ${load}, hearing`);
  await tryIt(`load ${load}: speaking`, async () => { await reply.speak(line); });
  await need(`load ${load}, both`);
  for (let turn = 0; turn < 4; turn += 1) await Promise.all([tryIt('both at once: hearing', async () => await hearBy(ears)), tryIt('both at once: speaking', async () => { await reply.speak(line); })]);
  await need(`load ${load}, after four turns of both at once`);
  await ears.unload('idle'); await stops.unload('idle'); await reply.unload('idle'); await sleep(6_000);
  await need(`load ${load}, all left, 8 s later (${Date.now() - began} ms in all)`);
}
}
say('the program, 6 s after the last engine left', { pid: host.pid }); await need('the program gone');
{ const began = Date.now(); await tryIt('hearing from a program that is not there', hear); say('ms to the first words from nothing', String(Date.now() - began)); const again = Date.now(); await speech.unload(); await tryIt('hearing from a program that is there', hear); say('ms to the first words, program there', String(Date.now() - again)); }
await speech.unload(); await reply.unload(); await host.letGo(); await sleep(1_000);
measuring = false;

if (DRY) { say('END OF THE DRY RUN'); process.exit(0); }
say('--- 2. the cache filled by a ferret: a big file, git status, every file name');
await ferret('cache', `dd if=/dev/zero of=/tmp/big bs=1M count=3000 status=none; cat /tmp/big >/dev/null; cd ${process.cwd()}; git status >/dev/null; find / -xdev -name nothing-of-this-name >/dev/null 2>&1; grep -rq nothing-of-this-text node_modules; exec sleep 3000`);
await sleep(45_000);
await picture('the cache is full');
if (await tryIt('hearing beside a full cache', hear)) {
  say('host', { pid: host.pid, cgroup: (await readFile(`/proc/${host.pid}/cgroup`, 'utf8')).trim(), env: await sh(`tr '\\0' '\\n' </proc/${host.pid}/environ | cut -d= -f1 | sort | tr '\\n' ' '`) });
  await picture('hearing loaded');
}
await tryIt('speaking beside it', async () => { await reply.speak('The three tests are green now.'); });
await picture('speaking asked');
await tryIt('hearing again', hear);
say('ferrets line of the status', { launchFailure: enforcement.launchFailure });

say('--- 3. ferrets grow to the soft edge: the daemon ends voice in order');
const soft = resolved.fleet.memoryHigh as number, one = Math.floor((facts.memoryCeilingBytes * 0.24) / 2 ** 20);
for (let i = 0; i < 6 && told.length === 0 && host.pid !== undefined; i += 1) { await ferret(`grow${i}`, hog(Math.min(one, Math.floor(soft / 2 ** 20 / 4)), 40)); await sleep(5_000); await picture(`grown ${i}`); }
await sleep(3_000); say('told', told); everyone('after the edge');
await tryIt('hearing at the edge', hear);
await sleep(42_000);

say('--- 4. the kernel ends voice, alone; the next start has its edge again');
keeper.pressed(); told.length = 0;
await tryIt('hearing', hear);
const pid4 = host.pid;
const waiting = tryIt('hearing while it is ended', async () => { for (;;) await hear(); });
await sh('systemctl --user set-property --runtime ferretry_fleet-voice.slice MemoryMax=300M');
await waiting; await sleep(500);
say('after', { told, old: pid4, alive: pid4 !== undefined && alive(pid4) }); everyone('after the kernel');
await tryIt('hearing, the next use', hear);
say('edges on the second start', (await sh('systemctl --user show ferretry_fleet.slice ferretry_fleet-voice.slice -p Id -p MemoryMax -p MemoryHigh -p MemorySwapMax -p CPUQuotaPerSecUSec -p CPUWeight -p TasksMax')).replaceAll('\n', ' '));
await picture('second start');
keeper.endedForMemory(); await host.letGo(); await sleep(500);
await tryIt('hearing after two endings', hear);
keeper.pressed(); await tryIt('hearing after a press', hear);
await speech.unload(); await reply.unload(); await host.letGo(); await sleep(1_000);

say('--- 5. an update while ferrets hold more than the new hard edge');
await sh(`systemctl --user set-property --runtime ferretry_fleet.slice MemoryMax=${Math.floor(facts.memoryCeilingBytes * 0.75)} MemoryHigh=infinity`);
const mb5 = Math.floor((facts.memoryCeilingBytes * 0.2) / 2 ** 20);
const fat = Math.ceil((resolved.fleet.memoryMax as number) / 2 ** 20 / mb5) + (facts.memoryCeilingBytes < 6 * G ? 0 : 1);
for (let i = 0; i < fat; i += 1) { const argv = ['systemd-run', '--user', '--scope', '--quiet', '--collect', `--slice=ferretry_fleet-old${i}.slice`, '--', 'bash', '-c', hog(mb5, 45)]; const c = Bun.spawn(argv, { env: { PATH: process.env.PATH ?? '', ...managers }, stderr: 'inherit' }); ferrets.push({ name: `old${i}`, pid: c.pid }); }
await sleep(8_000); await picture('before the first start of the new build'); everyone('before');
await ferret('new1', 'exec sleep 100'); await sleep(3_000); await picture('after it'); everyone('after');
await sleep(45_000); await ferret('new2', 'exec sleep 60'); await sleep(1_000); await picture('they are done, the next start'); everyone('at the end');
keeper.stop(); await host.terminate(); say('END'); process.exit(0);
