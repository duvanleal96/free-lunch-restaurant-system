// Bundling con esbuild. Sin frameworks HTTP: el artefacto es un handler Lambda puro.
import { build } from 'esbuild';

await build({
  entryPoints: { index: 'src/infrastructure/http/router.handler.ts' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  sourcemap: true,
  minify: true,
  // Conserva los nombres de clase: los errores de dominio se identifican por `name` en los logs.
  keepNames: true,
  // Lambda resuelve `index.handler` sobre dist/index.mjs
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
});
