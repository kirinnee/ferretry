// THROWAWAY: gives the rig's compiled daemon a restart over the same home and port.
const f='packages/app/tests/realworld/bad-network/compiled-daemon.ts';let s=await Bun.file(f).text();
const one=(a:string,b:string)=>{if(s.split(a).length!==2)throw new Error(a);s=s.replace(a,()=>b)};
one('    const second = await boot();\n','    let second = await boot();\n    (globalThis as Record<string, unknown>).__fyRestart = async (): Promise<string> => { const was = second.url; await halt(second.child); environment.FY_PORT = new URL(was).port; second = await boot(); return was + " -> " + second.url; };\n');
await Bun.write(f,s);console.log('patched restart');
