/**
 * The product's own speaker embedder (`SpeakerEmbedding`: TitaNet-small in the speaker thread of a real voice host), built the way
 * `speaker-embedding.realworld.test.ts` builds it. The model is fetched by the embedder itself unless `FY_SPEAKER_DIR` names a
 * folder that already holds it as `titanet-small`; `FY_SPEAKER_MODEL=<nemo_en_titanet_small.onnx>` copies a file you have into a
 * fresh folder under that name (its hash is still checked by the embedder).
 */
import { copyFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SpeakerEmbedding } from '../../../daemon/lib/speaker/embedder.ts';
import type { SpeakerThread } from '../../../daemon/lib/speaker/protocol.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';

export async function realEmbedder(): Promise<SpeakerEmbedding> {
  let dir = process.env.FY_SPEAKER_DIR;
  if (dir === undefined) {
    dir = await mkdtemp(join(tmpdir(), 'speaker-gate-'));
    const model = process.env.FY_SPEAKER_MODEL;
    if (model !== undefined) {
      await mkdir(dir, { recursive: true });
      await copyFile(model, join(dir, 'titanet-small'));
    }
  }
  const native = nativeFor('native');
  return new SpeakerEmbedding({
    http: { request: async (url, init) => await fetch(url, init) },
    clock: {
      after: (delay: unknown, fn: () => void) => {
        const timer = setTimeout(fn, Number(delay));
        return () => clearTimeout(timer);
      },
    } as never,
    engineFiles: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? ''),
    files: new DiskFiles(dir),
    native,
    start: () => nativeHost('speaker') as SpeakerThread,
    log: { info: () => undefined, warn: () => undefined },
  });
}
