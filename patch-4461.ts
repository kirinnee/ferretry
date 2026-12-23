import { readFileSync, writeFileSync } from 'node:fs';
// 1) compiled daemon can restart on the SAME port; 2) seed picks Google in voice.yaml when RIG_PICKGOOGLE=1
const cd = 'packages/app/tests/realworld/bad-network/compiled-daemon.ts';
let s = readFileSync(cd, 'utf8');
const rep = (a: string, b: string): void => { if (!s.includes(a)) throw new Error('missing ' + a.slice(0, 60)); s = s.replace(a, b); };
rep('    const second = await boot();\n', '    let second = await boot();\n    const fixedPort = Number(new URL(second.url).port);\n');
rep("      adminToken: () => adminTokenOf(home),\n", "      adminToken: () => adminTokenOf(home),\n      restart: async (): Promise<void> => {\n        await halt(second.child);\n        environment.FY_PORT = String(fixedPort);\n        second = await boot();\n      },\n");
rep('  stop(): Promise<void>;\n}', '  stop(): Promise<void>;\n  restart?(): Promise<void>;\n}');
writeFileSync(cd, s);
const wd = 'packages/app/tests/realworld/bad-network/world.ts';
let w = readFileSync(wd, 'utf8');
const m = '      await plantFerrets(home);\n';
if (!w.includes(m)) throw new Error('world marker');
w = w.replace(m, m + "      if (process.env.RIG_PICKGOOGLE === '1') {\n        await mkdir(join(home, 'config'), { recursive: true });\n        await writeFile(join(home, 'config', 'voice.yaml'), 'machineEngine: google\\n');\n      }\n");
writeFileSync(wd, w);
console.log('4461 patched');
