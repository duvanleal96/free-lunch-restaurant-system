#!/usr/bin/env node
// Quality gate del reto: el backend NO puede depender de un framework HTTP.
// Falla el build si aparece alguno en services/** o packages/**.
import { readFileSync } from 'node:fs';
import { globSync } from 'node:fs';

const BANNED = ['express', 'fastify', '@nestjs/core', 'koa', '@hapi/hapi', 'restify', 'hono'];
const files = globSync('{services,packages}/*/package.json');
let violations = [];

for (const file of files) {
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const banned of BANNED) {
    if (deps[banned]) violations.push(`${file} → ${banned}@${deps[banned]}`);
  }
}

if (violations.length) {
  console.error('✗ Frameworks HTTP prohibidos por el reto:\n' + violations.map(v => '  ' + v).join('\n'));
  process.exit(1);
}
console.log(`✔ Sin frameworks HTTP en el backend (${files.length} paquetes revisados)`);
