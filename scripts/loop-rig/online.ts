/** Something listens where the outside names point (this machine itself), so Ferretry does not take the sealed rig for a cut internet line.
 * It speaks no TLS: a connection is answered with a refusal in plain text, and nothing leaves the machine. */
Bun.listen({ hostname: '127.0.0.1', port: 443, socket: { open: s => { s.end('HTTP/1.1 503 a rig\r\n\r\n'); }, data() {}, error() {} } });
console.log('something listens for the outside names');
