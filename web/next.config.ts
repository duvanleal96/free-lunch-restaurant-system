import path from 'node:path';
import type { NextConfig } from 'next';

/**
 * `@restaurant/contracts` es la única fuente de verdad de los tipos de la API.
 * Se consume desde su código fuente (sin paso de build previo) mediante un alias:
 * `externalDir` autoriza compilar TypeScript fuera de `web/` y `extensionAlias`
 * resuelve los imports `./x.js` de NodeNext hacia los `.ts` reales.
 */
const repoRoot = path.resolve(import.meta.dirname, '..');
const contractsEntry = path.resolve(repoRoot, 'packages/contracts/src/index.ts');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Monorepo: la raíz de trazado es el repositorio, no solo `web/`.
  outputFileTracingRoot: repoRoot,
  experimental: { externalDir: true },
  turbopack: {
    root: repoRoot,
    resolveAlias: { '@restaurant/contracts': contractsEntry },
  },
  webpack: (config) => {
    config.resolve ??= {};
    config.resolve.alias = {
      ...(config.resolve.alias as Record<string, string>),
      '@restaurant/contracts': contractsEntry,
    };
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias as Record<string, string[]> | undefined),
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
};

export default nextConfig;
