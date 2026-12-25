/** Something listens where the outside names point (this machine itself), so Ferretry does not take the sealed rig for a cut internet line.
 * It speaks no TLS and nothing leaves the machine. While the file OFFLINE stands beside this one nobody listens: the internet is "down". */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
const flag = join(import.meta.dir, 'OFFLINE');
const listen = () => Bun.listen({ hostname: '127.0.0.1', port: 443, socket: { open: s => { s.end('HTTP/1.1 503 a rig\r\n\r\n'); }, data() {}, error() {} } });
let server: ReturnType<typeof listen> | undefined = listen();
console.log('something listens for the outside names');
setInterval(() => {
  if (existsSync(flag) && server !== undefined) { server.stop(true); server = undefined; }
  else if (!existsSync(flag) && server === undefined) server = listen();
}, 200);
