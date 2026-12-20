import { expect, test } from 'bun:test';
import { line, nextId, settle, tailRig } from './support.ts';

/** A replayable transcript oracle: the seed determines the input, disk failures and restart boundaries. */
const requested = process.env.FY_TAIL_DATA_SEEDS;
if (requested !== undefined && !/^[1-9]\d{0,3}$/.test(requested))
  throw new Error('FY_TAIL_DATA_SEEDS must name a positive seed count');
const seeds =
  requested === undefined ? [19, 73, 283, 421] : Array.from({ length: Number(requested) }, (_, index) => index + 1);
for (const seed of seeds)
  test(`seed ${seed}: transcript recovery preserves each record once in file order`, async () => {
    let randomState = seed;
    const random = (n: number): number => {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      return randomState % n;
    };
    const rig = tailRig();
    let connection = await rig.connect();
    let fileNumber = 0;
    let file = `/demo/seed-${seed}-${fileNumber}.jsonl`;
    const contents = new Map<string, string>([[file, '']]);
    const expected: string[] = [];
    const follow = async (): Promise<void> => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const result = await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
        await settle();
        if (result.ok) return;
        await rig.time.advance(1000);
      }
      throw new Error(`seed ${seed}: attach did not recover`);
    };
    const append = (text: string): void => {
      contents.set(file, (contents.get(file) ?? '') + text);
      rig.files.append(file, text);
    };
    const restart = async (): Promise<void> => {
      if (random(2) === 0) rig.crash(`seed-${seed}-crash-${randomState}`);
      else await rig.restart(`seed-${seed}-restart-${randomState}`);
      rig.host.start();
      connection = await rig.connect();
      await follow();
    };
    rig.host.start();
    rig.files.append(file, '');
    await follow();
    for (let n = 0; n < 48; n += 1) {
      // Simulate missed filesystem notifications. Only the sweep or a later attach can discover these bytes.
      for (const wakers of rig.files.watched.values()) wakers.clear();
      if (random(5) === 0) rig.db.fail.push({ kind: 'failed', message: 'invented storage outage' });
      const id = `seed-${seed}-record-${n}`;
      const unit = ['plain text', '森林の道', '🌲🦊✨', 'short'][random(4)]!;
      const text = unit.repeat(random(7) === 0 ? 9000 : 1 + random(8));
      const serialized = line(id, text);
      if (random(3) === 0) {
        const half = serialized.indexOf('text') + 2;
        append(serialized.slice(0, half));
        if (random(2) === 0) await restart();
        append(serialized.slice(half));
      } else append(serialized);
      expected.push(id);
      if (random(4) === 0) rig.files.replace(file, contents.get(file)!);
      if (random(5) === 0) await restart();
      if (random(5) === 0) {
        if (random(2) === 0) {
          connection.daemon.close('ended');
          connection.process.close('ended');
          rig.crash(`seed-${seed}-switch-crash-${n}`);
          rig.host.start();
          const lastId = `seed-${seed}-outgoing-${n}`;
          expected.push(lastId);
          contents.set(file, (contents.get(file) ?? '') + line(lastId, '最後の言葉 🦊'));
          // Replace the old object while the host is down, before it learns the different desired path.
          rig.files.replace(file, contents.get(file)!);
          connection = await rig.connect();
        }
        fileNumber += 1;
        file = `/demo/seed-${seed}-${fileNumber}.jsonl`;
        contents.set(file, '');
        rig.files.append(file, '');
        await follow();
      }
      await rig.time.advance(1000);
      await settle();
    }
    rig.db.fail.length = 0;
    for (let round = 0; round < 3; round += 1) {
      await rig.time.advance(1000);
      await settle();
    }
    await rig.host.stop();
    const actual = (
      rig.db.raw.query("SELECT record_id FROM tail_log WHERE kind != 'turn' ORDER BY g").all() as {
        record_id: string;
      }[]
    ).map(row => row.record_id);
    expect(actual).toEqual(expected);
    expect(new Set(actual).size).toBe(expected.length);
    rig.db.raw.close();
  });
