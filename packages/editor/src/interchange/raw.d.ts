// Test fixtures are read with Vite's `?raw` (Vitest runs on Vite): the file's text.
declare module '*?raw' {
  const text: string;
  export default text;
}
