/**
 * The daemon half. It runs as its own process, started only after you approved this exact folder. It answers the routes
 * its manifest declares: each handler gets the request and returns { status?, headers?, json? | text? }.
 */
export default {
  routes: {
    'GET /v1/hello-panel/time': () => ({ json: { now: new Date().toISOString() } }),
  },
};
