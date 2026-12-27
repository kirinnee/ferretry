// Downloads the pinned speech + reply files into $MODELS/<dir>/<role>, size+sha256 checked, skipping what is already right.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ENGINE_DIR, ENGINE_FILES } from './packages/plugins/voice/daemon/lib/engine/catalog.ts';
import { nativeTargetFor } from './packages/plugins/voice/daemon/lib/native/catalog.ts';
import { SPEAKER_DIR, SPEAKER_MODEL } from './packages/plugins/voice/daemon/lib/speaker/catalog.ts';
import { KWS_DIR, KWS_FILES } from './packages/plugins/voice/daemon/lib/engine/catalog.ts';
import { REPLY_DIR, REPLY_FILES } from './packages/plugins/voice/daemon/lib/reply/catalog.ts';

const root = process.env.MODELS ?? '/home/kirin/voice-models';
const native = process.env.RIG_NATIVE === '0' ? undefined : nativeTargetFor(process.platform, process.arch);
const groups = [
  [ENGINE_DIR, ENGINE_FILES],
  ...(native === undefined ? [] : ([[ENGINE_DIR, native.files]] as const)),
  [REPLY_DIR, REPLY_FILES],
  [SPEAKER_DIR, [SPEAKER_MODEL]],
  [KWS_DIR, KWS_FILES],
] as const;
for (const [dir, files] of groups) {
  await mkdir(join(root, dir), { recursive: true });
  for (const file of files) {
    const target = join(root, dir, file.role);
    const ok = await stat(target).then(
      async s => s.size === file.bytes && createHash('sha256').update(await readFile(target)).digest('hex') === file.sha256,
      () => false,
    );
    if (ok) {
      console.log(`have ${dir}/${file.role}`);
      continue;
    }
    const response = await fetch(file.url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`${file.url}: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (bytes.byteLength !== file.bytes || sha !== file.sha256)
      throw new Error(`${dir}/${file.role}: got ${bytes.byteLength} bytes sha ${sha}`);
    await writeFile(`${target}.part`, bytes);
    await rename(`${target}.part`, target);
    console.log(`got ${dir}/${file.role} ${bytes.byteLength}`);
  }
}
console.log(`MODELS_READY ${root}`);
