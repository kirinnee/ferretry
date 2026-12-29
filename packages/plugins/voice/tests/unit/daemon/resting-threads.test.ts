import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESTING, restingCpu, SETTINGS_FILE } from '../../../daemon/worker/resting-threads.ts';

/** What the native engine is told so that its waiting threads rest. sherpa-onnx ENDS THE PROCESS over a settings file it cannot open. */
const made: string[] = [];
const folder = async (): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), 'voice-rest-'));
  made.push(path);
  return path;
};
afterEach(async () => {
  for (const path of made.splice(0)) await rm(path, { recursive: true, force: true });
});

describe('the settings of a native engine', () => {
  test('are written beside its library, and the engine is named that very file', async () => {
    const dir = await folder();
    expect(await restingCpu(join(dir, 'sherpa-onnx.node'))).toBe(`cpu:${join(dir, SETTINGS_FILE)}`);
    expect(await readFile(join(dir, SETTINGS_FILE), 'utf8')).toBe(RESTING);
    expect(await readdir(dir), 'nothing half written is left').toEqual([SETTINGS_FILE]);
  });

  test('say in onnxruntime’s own words that no thread waits by spinning, and that memory is given back', () => {
    expect(RESTING.split('\n')).toEqual([
      'SessionConfig.session.intra_op.allow_spinning=0',
      'SessionConfig.session.inter_op.allow_spinning=0',
      'EnableCpuMemArena=0',
      '',
    ]);
  });

  test('are written anew at every load, over whatever stood there', async () => {
    const dir = await folder();
    await writeFile(join(dir, SETTINGS_FILE), 'something else');
    await restingCpu(join(dir, 'sherpa-onnx.node'));
    expect(await readFile(join(dir, SETTINGS_FILE), 'utf8')).toBe(RESTING);
  });

  test('that cannot be written are never named: the engine runs as it comes', async () => {
    const dir = await folder();
    expect(await restingCpu(join(dir, 'gone', 'sherpa-onnx.node'))).toBe('cpu');
    // A folder stands where the file would: the write works, the rename does not.
    await mkdir(join(dir, SETTINGS_FILE, 'full'), { recursive: true });
    expect(await restingCpu(join(dir, 'sherpa-onnx.node'))).toBe('cpu');
    expect(await readdir(dir), 'nothing half written is left').toEqual([SETTINGS_FILE]);
  });
});
