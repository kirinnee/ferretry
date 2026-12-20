const mode = process.argv[2];
process.on('SIGHUP', () => undefined);
if (mode !== 'hup') process.on('SIGTERM', () => undefined);
if (mode === 'grandchild') {
  const done = process.argv[3] as string;
  const ready = `${done}.ready`;
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `process.on('SIGHUP',()=>{});process.on('SIGTERM',()=>{});await Bun.write(${JSON.stringify(ready)},'ready');setInterval(async()=>{if(await Bun.file(${JSON.stringify(done)}).exists())process.exit(0)},10)`,
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  while (!(await Bun.file(ready).exists())) await Bun.sleep(5);
  console.log(JSON.stringify({ grandchild: child.pid }));
}
console.log('{"ready":true}');
setInterval(() => undefined, 1000);
