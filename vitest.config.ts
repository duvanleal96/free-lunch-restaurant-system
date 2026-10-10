import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const at = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

/**
 * Configuración de la suite de backend (Fase 3 de ASDD).
 *
 * Los alias apuntan al CÓDIGO FUENTE de los paquetes del monorepo y no a `dist/`:
 * así los tests no dependen de haber compilado antes y la cobertura mide `src/`.
 * `web/` queda fuera a propósito: es territorio del agente de frontend.
 */
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@restaurant\/platform\/testing$/,
        replacement: at('./packages/platform/src/testing.ts'),
      },
      { find: /^@restaurant\/platform$/, replacement: at('./packages/platform/src/index.ts') },
      { find: /^@restaurant\/contracts$/, replacement: at('./packages/contracts/src/index.ts') },
    ],
  },
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts', 'services/*/tests/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: './coverage',
      // Lógica de dominio y aplicación: lo que el gate del 80 % de CI debe medir.
      include: [
        'services/*/src/domain/**/*.ts',
        'services/*/src/application/**/*.ts',
        'packages/platform/src/domain/**/*.ts',
        'packages/platform/src/infrastructure/resilience/**/*.ts',
        'packages/platform/src/infrastructure/http/**/*.ts',
        'packages/platform/src/infrastructure/events/sqs-consumer.ts',
      ],
      // Los puertos son interfaces puras: no tienen sentencias que ejecutar.
      exclude: ['**/ports/**', '**/*.port.ts', '**/index.ts', '**/*.d.ts'],
    },
  },
});
