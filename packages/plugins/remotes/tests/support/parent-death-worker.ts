/** Disposable worker process using the production browser subprocess adapter. Its parent SIGKILLs this process. */
import { startBrowserProgram } from '../../agent/drivers/browser/child.ts';

const program = process.argv[2];
if (program === undefined) throw new Error('browser host entry is required');
const child = startBrowserProgram([process.execPath, program, '--host'], process.env);
child.write(
  `${JSON.stringify({ v: 2, proxy: null, identity: 'work', viewport: { width: 800, height: 600 }, mode: 'headless', engine: 'chromium' })}\n`,
);
for await (const text of child.output) process.stdout.write(text);
process.exitCode = (await child.exited) ?? 1;
