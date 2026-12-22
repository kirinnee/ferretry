/** `import text from './callsigns.txt' with { type: 'text' }`: the bundler inlines the file into the compiled daemon. */
declare module '*/callsigns.txt' {
  const text: string;
  export default text;
}
