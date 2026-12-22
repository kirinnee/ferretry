/** Node preload for the pinned npm process. No credential is embedded in this daemon-written file. */
export function npmTransportGuard(registry: string): string {
  return `'use strict';
const http = require('node:http');
const https = require('node:https');
const { urlToHttpOptions } = require('node:url');
const approved = ${JSON.stringify(`https://${registry}/`)};
const origin = new URL(approved).origin;
const destinationMessage = 'Registry requests must stay on the approved HTTPS origin ' + origin + '.';
function refusal(message) {
  const error = new Error(message);
  error.code = 'EREGISTRYBOUNDARY';
  return error;
}
for (const [transport, protocol, defaultPort] of [[http, 'http:', 80], [https, 'https:', 443]]) {
  const request = transport.request;
  transport.request = function(...args) {
    const first = args[0];
    const options = typeof first === 'string' || first instanceof URL
      ? { ...urlToHttpOptions(new URL(first)), ...(typeof args[1] === 'object' ? args[1] : {}) }
      : first || {};
    const hostname = options.hostname || options.host || 'localhost';
    const port = options.port || options.defaultPort || defaultPort;
    let destination;
    try {
      destination = new URL((options.protocol || protocol) + '//' + hostname + ':' + port).origin;
    } catch {
      throw refusal(destinationMessage);
    }
    if (protocol !== 'https:' || destination !== origin || options.socketPath)
      throw refusal(destinationMessage);
    const child = Reflect.apply(request, this, args);
    const emit = child.emit;
    child.emit = function(event, ...values) {
      if (event === 'response' && values[0].statusCode >= 300 && values[0].statusCode < 400) {
        // Keep the response alive until the request destroys its socket WITH the refusal. Destroying the response
        // first closes that socket without the error, leaving npm's fetch promise waiting until its timeout.
        values[0].on('error', () => {});
        this.destroy(refusal('Registry redirects are refused because the token is approved only for ' + origin + '.'));
        return false;
      }
      return Reflect.apply(emit, this, [event, ...values]);
    };
    return child;
  };
  transport.get = function(...args) {
    const child = transport.request(...args);
    child.end();
    return child;
  };
}
require('node:module').syncBuiltinESMExports();
`;
}
