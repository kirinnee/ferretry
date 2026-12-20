/** A stand-in for the Tail host: starts one wrapper through the real spawner and says `ready` once the wrapper does. Killed hard by the test. */
import { childWrapperSpawner } from '../../tail/adapters/wrapper-child.ts';

const [, , program, folder] = process.argv;
const spawner = childWrapperSpawner(program, { TMPDIR: folder, PATH: process.env.PATH });
spawner.start(() => {
  process.stdout.write('ready\n');
});
await new Promise<never>(() => undefined);
