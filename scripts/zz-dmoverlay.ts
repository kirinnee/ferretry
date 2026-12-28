// Throwaway measuring helper: puts a durian-markdown patch (diff only, CSS and source) onto the installed package source.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const root = dirname(createRequire(join(process.cwd(), 'packages/plugins/conversation/package.json')).resolve('durian-markdown/package.json'));
const r = Bun.spawnSync(['patch', '-p1', '-d', root, '--no-backup-if-mismatch', '-i', join(process.cwd(), process.argv[2]!)], { stdout: 'pipe', stderr: 'pipe' });
console.log(new TextDecoder().decode(r.stdout), new TextDecoder().decode(r.stderr));
if (r.exitCode !== 0) process.exit(1);
console.log('OVERLAY OK', root);
