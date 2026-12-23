import { chromium } from 'playwright-core';
import { readFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
const W=process.cwd();
const [,, out, only=''] = process.argv;
const dir='/tmp/home-pics-build-'+process.pid; await mkdir(dir,{recursive:true}); await mkdir(out,{recursive:true});
const entry=process.env.ENTRY ?? W+'/packages/app/tests/integration/fixtures/zz-home-scene.tsx';
const c=Bun.spawnSync([process.execPath,W+'/packages/app/tests/support/browser/build-scene.ts','--out',dir,'--entry',entry],{cwd:W+'/packages/app'});
if(c.exitCode!==0){console.log(c.stderr.toString().slice(-3000),c.stdout.toString().slice(-1000));process.exit(1)}
const m=JSON.parse(c.stdout.toString().trim().split('\n').at(-1)!);
const css=await readFile(m.css,'utf8'), js=await readFile(m.js,'utf8');
const html=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
const srv=Bun.serve({hostname:'127.0.0.1',port:0,fetch:async r=>{const p=new URL(r.url).pathname;if(p==='/app.js')return new Response(js,{headers:{'content-type':'text/javascript'}});const n=p.split('/').at(-1)??'';if(!n.includes('.'))return new Response(html,{headers:{'content-type':'text/html'}});const f=Bun.file(join(dir,basename(n)));return (await f.exists())?new Response(f):new Response('no',{status:404})}});
const b=await chromium.launch({executablePath:Bun.which('google-chrome')??Bun.which('chromium')??undefined,headless:true});
const looks={paint:'look=default',studio:'style=studio&palette=studio'} as Record<string,string>;
const cells:[string,number,number,string,string,string][]=[];
for(const l of (await readFile(process.env.CELLS!,'utf8')).trim().split('\n')){const [name,w,h,look,mode,st]=l.split(' ');cells.push([name,+w,+h,look,mode,st] as any)}
for(const [name,w,h,look,mode,st] of cells){ if(only&&!name.includes(only))continue;
 const phone=w<700; const ctx=await b.newContext({viewport:{width:w,height:h},deviceScaleFactor:w>2000?1:2,isMobile:w<900,hasTouch:w<900,colorScheme:mode as any,timezoneId:'America/Los_Angeles',reducedMotion:'reduce'});
 const p=await ctx.newPage(); const errs:string[]=[];p.on('pageerror',e=>errs.push(e.message));
 await p.goto(`${srv.url.origin}/d/ws?${looks[look]}&mode=${mode}&state=${st}`);
 await p.waitForSelector(process.env.WAIT ?? '.fy-quiet',{timeout:20000}).catch(()=>errs.push('no foot'));
 await p.evaluate(()=>document.fonts.ready); await p.waitForTimeout(700);
 await p.waitForTimeout(st.startsWith('silent')?7000:+(process.env.LINGER??0)); if(process.env.ASKED){const a=await p.evaluate(()=>(window as any).__asked as string[]);const c:Record<string,number>={};for(const x of a)c[x]=(c[x]??0)+1;console.log(name,a.length,JSON.stringify(c,null,1))}
 if(process.env.REOPEN){await p.reload();await p.waitForSelector('.fy-home');await p.waitForTimeout(4700);const a=await p.evaluate(()=>(window as any).__asked as string[]);const c:Record<string,number>={};for(const x of a)c[x]=(c[x]??0)+1;console.log(name,'SECOND',a.length,JSON.stringify(c))}
 const info=await p.evaluate(()=>{const m=document.querySelector('.fy-main') as HTMLElement;const h=document.querySelector('.fy-home') as HTMLElement;return {pageW:h?.offsetWidth,overX:m?m.scrollWidth-m.clientWidth:null,tall:m?m.scrollHeight:null}});
 const bad=await p.evaluate(touch=>{const h=document.querySelector('.fy-home');if(!h)return ['no home'];const out:string[]=[];for(const e of h.querySelectorAll('*')){const own=[...e.childNodes].some(n=>n.nodeType===3&&n.textContent!.trim()!=='');const r=e.getBoundingClientRect();if(r.width===0)continue;if(own&&parseFloat(getComputedStyle(e).fontSize)<12)out.push('small text '+getComputedStyle(e).fontSize+': '+e.textContent!.slice(0,30));if(touch&&e.matches('a,button')&&r.height<43.5)out.push('low target '+Math.round(r.width)+'x'+Math.round(r.height)+': '+e.textContent!.slice(0,30));if(r.right>innerWidth+1)out.push('off right: '+e.className)}return [...new Set(out)].slice(0,12)},w<900); if(bad.length)console.log('  !',name,bad.join(' | '));
 await p.screenshot({path:`${out}/${name}.jpg`,type:"jpeg",quality:78}); console.log(name,'HEAD',await p.evaluate(()=>[...document.querySelectorAll('.fy-home__say,.fy-needs .fy-need__title,.fy-needs .fy-hm__note')].filter(e=>(e as HTMLElement).offsetParent!==null).map(e=>e.textContent).join(' / ')));console.log(name,JSON.stringify(info),errs.join('|').slice(0,300)); await ctx.close(); }
await b.close(); srv.stop(true);
