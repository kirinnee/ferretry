// A worker that says it is up and then waits: its thread is alive until it is terminated.
declare const self: Worker;
self.onmessage = () => undefined;
self.postMessage('up');
