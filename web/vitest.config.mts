import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const fromRoot = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // tsconfig usa `jsx: preserve` (lo compila Next); aquí hay que transformarlo.
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: [
      // Mismos alias que tsconfig.json `paths`.
      { find: /^@restaurant\/contracts$/, replacement: fromRoot('../packages/contracts/src/index.ts') },
      { find: /^@\//, replacement: fromRoot('./') },
    ],
    // Una sola copia de estas librerías aunque `packages/contracts` las importe.
    dedupe: ['zod', 'react', 'react-dom', '@tanstack/react-query'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['__tests__/**/*.test.{ts,tsx}'],
    css: false,
  },
});
