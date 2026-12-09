// Vite's asset-URL queries, as the speech engines import them: `?worker&url` is a worker script's built URL and `?url`
// is a binary's. The bundler resolves them; nothing else types them.
declare module '*?worker&url' {
  const url: string;
  export default url;
}
declare module '*?url' {
  const url: string;
  export default url;
}

declare module '*?inline' {
  /** A file's bytes as a `data:` URL the build wrote into the script itself: no request is ever made for it. */
  const dataUrl: string;
  export default dataUrl;
}
