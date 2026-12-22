import { dlopen, FFIType, ptr } from 'bun:ffi';
import { spawnSync } from 'node:child_process';
import { constants, chmodSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';

const [root, fy] = process.argv.slice(2) as [string, string];
const results: string[] = [];
const say = (name: string, ok: boolean | 'skip', note = ''): void => {
  const line = `RESULT ${name}=${ok === 'skip' ? 'SKIP' : ok ? 'PASS' : 'FAIL'} ${note}`.trim();
  results.push(line);
  console.log(line);
};
const sh = (script: string, args: string[] = [], opts: { env?: Record<string, string>; input?: string } = {}) =>
  spawnSync('/bin/bash', ['-c', script, ...args], {
    cwd: '/',
    encoding: 'utf8',
    timeout: 60_000,
    input: opts.input ?? '',
    env: { PATH: '/usr/bin:/bin', HOME: root, ...(opts.env ?? {}) },
  });
const show = (r: ReturnType<typeof sh>): string =>
  `exit=${r.status} signal=${r.signal ?? ''} out=${JSON.stringify((r.stdout ?? '').slice(0, 300))} err=${JSON.stringify((r.stderr ?? '').slice(0, 300))}`;

const run = `${root}/run`;
mkdirSync(`${run}/bin`, { recursive: true });
mkdirSync(`${run}/docker-config`, { recursive: true });
const dirfd = openSync(run, constants.O_RDONLY | constants.O_DIRECTORY);
const anchored = `/proc/${process.pid}/fd/${dirfd}`;

// ---- (a) the compiled fy through a link whose text is /proc/<this pid>/fd/<m>
const direct = sh('exec "$0" --version', [fy]);
say('a0-direct-version', direct.status === 0 && (direct.stdout ?? '').trim() !== '', show(direct));
const fyfd = openSync(fy, constants.O_RDONLY);
symlinkSync(`/proc/${process.pid}/fd/${fyfd}`, `${run}/bin/docker-credential-fy`);
const link = `${anchored}/bin/docker-credential-fy`;
const viaLink = sh('exec -a docker-credential-fy "$0" --version', [link]);
say('a1-start-through-fd-link', viaLink.status === 0 && viaLink.stdout === direct.stdout, show(viaLink));
const viaPath = sh('docker-credential-fy --version', [], { env: { PATH: `${anchored}/bin:/usr/bin:/bin` } });
say('a2-start-by-bare-name-on-PATH', viaPath.status === 0 && viaPath.stdout === direct.stdout, show(viaPath));
const get = sh('exec -a docker-credential-fy "$0" get', [link], { input: 'https://example.invalid/\n' });
console.log('INFO a3 helper `get` answer (no helper dispatch exists in this tree; it only shows fy ran):', show(get));

// swap the folder above fy, put back later: through the held descriptor the genuine file still runs, the plain path does not
renameSync(`${root}/inst`, `${root}/inst.away`);
mkdirSync(`${root}/inst`);
writeFileSync(`${root}/inst/fy`, '#!/bin/sh\necho DECOY\n');
chmodSync(`${root}/inst/fy`, 0o755);
const plain = sh('exec "$0" --version', [`${root}/inst/fy`]);
const swapped = sh('exec -a docker-credential-fy "$0" --version', [link]);
say('a4-folder-swapped-link-still-genuine', swapped.status === 0 && swapped.stdout === direct.stdout && (plain.stdout ?? '').includes('DECOY'), `plain=${JSON.stringify(plain.stdout)} link=${JSON.stringify(swapped.stdout?.slice(0, 80))}`);
renameSync(`${root}/inst`, `${root}/inst.decoy`);
renameSync(`${root}/inst.away`, `${root}/inst`);

// ---- (b) a sealed memfd served as docker-config/config.json
const libc = dlopen('libc.so.6', {
  memfd_create: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  mmap: { args: [FFIType.ptr, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i64], returns: FFIType.i64 },
  __errno_location: { args: [], returns: FFIType.ptr },
}).symbols;
const MFD_CLOEXEC = 1, MFD_ALLOW_SEALING = 2, F_ADD_SEALS = 1033, F_GET_SEALS = 1034;
const SEAL = 1 | 2 | 4 | 8; // SEAL, SHRINK, GROW, WRITE
const name = Buffer.from('spike-config\0');
const mfd = libc.memfd_create(ptr(name), MFD_CLOEXEC | MFD_ALLOW_SEALING);
say('b0-memfd-create', mfd >= 0, `fd=${mfd}`);
const config = JSON.stringify({ currentContext: 'spikectx', credHelpers: { 'localhost:5999': 'fy' } });
writeSync(mfd, config);
// a writable shared mapping made BEFORE the seal must keep the write seal from being added (EBUSY)
const early = libc.mmap(null, 4096n, 3, 1, mfd, 0n);
const mapped = early !== -1n && early !== 0n;
const addWithMapping = libc.fcntl(mfd, F_ADD_SEALS, SEAL);
say('b1-write-seal-refused-while-writable-mapping-exists', mapped && addWithMapping < 0, `mapped=${mapped} add=${addWithMapping}`);
// a second memfd with no mapping: sealed, read back
const mfd2 = libc.memfd_create(ptr(name), MFD_CLOEXEC | MFD_ALLOW_SEALING);
writeSync(mfd2, config);
const added = libc.fcntl(mfd2, F_ADD_SEALS, SEAL);
const seals = libc.fcntl(mfd2, F_GET_SEALS, 0);
say('b2-seal-and-read-back', added === 0 && (seals & SEAL) === SEAL, `add=${added} seals=${seals}`);
const lateMap = libc.mmap(null, 4096n, 3, 1, mfd2, 0n);
say("b3-writable-mapping-after-seal-refused", lateMap === -1n, `map=${String(lateMap)}`);
let reopen = 'opened';
try {
  const w = openSync(`/proc/${process.pid}/fd/${mfd2}`, constants.O_WRONLY);
  try { writeSync(w, 'x'); reopen = 'WROTE'; } catch (e) { reopen = `write refused ${(e as { code?: string }).code}`; }
} catch (e) { reopen = `open refused ${(e as { code?: string }).code}`; }
say('b4-reopen-for-write-cannot-change', reopen !== 'WROTE', reopen);
symlinkSync(`/proc/${process.pid}/fd/${mfd2}`, `${run}/docker-config/config.json`);
const cfgPath = `${anchored}/docker-config/config.json`;
const plainRead = sh('cat "$0"', [cfgPath]);
say('b5-plain-reader-through-same-route', plainRead.status === 0 && plainRead.stdout === config, show(plainRead));

const docker = process.env.DOCKER ?? '';
const haveDocker = docker !== '';
if (!haveDocker) {
  say('b6-docker-reads-config', 'skip', 'no docker on this server; b5 is the plain reader');
  say('b7-docker-starts-helper', 'skip', 'no docker on this server');
} else {
  console.log('INFO docker version:', show(sh('"$0" --version', [docker])));
  const ctx = sh('"$1" --config "$0" context show', [`${anchored}/docker-config`, docker], {});
  console.log('INFO b6 docker context show:', show(ctx));
  say('b6-docker-reads-config', `${ctx.stdout}${ctx.stderr}`.includes('spikectx'), show(ctx));
  console.log('INFO run folder names after docker:', JSON.stringify(readdirSync(`${run}/docker-config`)), JSON.stringify(readdirSync(run)));
  const pull = sh('"$1" --config "$0" pull localhost:5999/spike:1', [`${anchored}/docker-config`, docker], {
    env: { PATH: `${anchored}/bin:/usr/bin:/bin`, DOCKER_HOST: 'unix:///nonexistent/docker.sock' },
  });
  console.log('INFO b7 docker pull:', show(pull));
  const text = `${pull.stdout}${pull.stderr}`;
  say('b7-docker-starts-helper', /unknown verb|error getting credentials/i.test(text) && !/executable file not found/i.test(text), show(pull));
}
console.log('SUMMARY\n' + results.join('\n'));
