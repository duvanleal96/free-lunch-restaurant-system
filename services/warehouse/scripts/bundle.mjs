#!/usr/bin/env node
// Empaqueta el servicio en UN artefacto `dist/index.js` con `handler` exportado:
// es exactamente lo que `lambda.Code.fromAsset('services/warehouse/dist')` sube (infra/lib).
// Los SDK de AWS se dejan externos porque ya vienen en el runtime de Lambda.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/lambda.ts'],
  // `.mjs` NO es cosmético: Lambda carga un `.js` como CommonJS, y como el bundle es
  // ESM fallaría con `Runtime.UserCodeSyntaxError` en el primer arranque.
  outfile: 'dist/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  minify: true,
  external: ['@aws-sdk/*'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
});

console.log('✔ dist/index.mjs listo');
