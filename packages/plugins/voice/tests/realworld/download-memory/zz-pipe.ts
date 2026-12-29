// Throwaway: the REAL voice host is killed while a download is on its way to it. Does this program live on?
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';
process.on('exit', code => console.log(`PIPE|exit ${String(code)}`));
const root = mkdtempSync(join(tmpdir(), 'pipe-')); mkdirSync(join(root, 'speech'));
const spawns = processSpawn();
const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
let count = 0;
const chunks = (async function* () { for (;;) { count += 1; if (count === 9) process.kill(spawns.pids.at(-1) ?? 0, 'SIGKILL'); yield new Uint8Array(262_144); } })();
await host.bulk.put({ dir: root, name: 'speech/model', bytes: 1_000_000_000, sha256: 'a'.repeat(64) }, chunks).then(() => console.log('PIPE|saved'), (error: unknown) => console.log(`PIPE|the download said: ${String(error)}`));
await Bun.sleep(1_500);
console.log('PIPE|alive at the end');
process.exit(0);
