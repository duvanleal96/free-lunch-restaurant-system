#!/usr/bin/env node
/**
 * Gate de costura de configuración.
 *
 * Los dos defectos más caros de este proyecto no fueron bugs de lógica: fueron
 * nombres que no coincidían entre lo que la infraestructura INYECTA y lo que el
 * servicio LEE. Ningún test unitario los cruza, porque cada lado es coherente
 * consigo mismo. Solo se manifiestan en el despliegue — y la degradación elegante
 * los camufla como si estuvieran "manejados".
 *
 * Compara el template REAL sintetizado por el CDK contra el esquema Zod de entorno
 * de cada servicio. No adivina leyendo TypeScript: usa la verdad de campo.
 *
 * Uso:  cd infra && npx cdk synth --quiet  &&  node scripts/verify-env-contract.mjs
 */
import { readFileSync, existsSync } from 'node:fs';

const TEMPLATE = 'infra/cdk.out/free-lunch-services.template.json';

if (!existsSync(TEMPLATE)) {
  console.error(`✗ Falta ${TEMPLATE}. Ejecuta primero: cd infra && npx cdk synth --quiet`);
  process.exit(1);
}

/**
 * Helpers de `@restaurant/platform` que ya aportan un valor por defecto, así que un
 * campo que los use NO es obligatorio aunque la palabra "default" no esté en su línea.
 */
const FALLBACK_HELPERS = ['csv', 'optionalString', 'numeric('];

/**
 * Claves declaradas en el esquema Zod de entorno del servicio.
 * Devuelve nombre -> ¿tiene valor por defecto o es opcional?
 *
 * Resuelve también los helpers declarados localmente en el propio archivo: si
 * `const numeric = (f) => z.string().optional()...`, cualquier campo que lo use
 * hereda ese carácter opcional. Sin esto el gate daría falsos positivos, y un gate
 * que grita sin motivo acaba ignorado.
 */
const declaredBy = (service) => {
  const src = readFileSync(`services/${service}/src/config/env.ts`, 'utf8');

  const localFallbackHelpers = [...src.matchAll(/const\s+(\w+)\s*=\s*(?:\([^)]*\)\s*=>\s*)?\n?\s*z[\s\S]{0,200}?;/g)]
    .filter((m) => /\.optional\(\)|\.default\(/.test(m[0]))
    .map((m) => m[1]);
  const fallbacks = [...FALLBACK_HELPERS, ...localFallbackHelpers.map((h) => h + '(')]
    .concat(localFallbackHelpers);

  const keys = new Map();
  for (const line of src.split('\n')) {
    const m = /^ {2}([A-Z][A-Z0-9_]*):(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2];
    const hasFallback =
      /\.optional\(\)|\.default\(/.test(value) || fallbacks.some((h) => value.includes(h));
    keys.set(m[1], hasFallback);
  }
  return keys;
};

/** AWS Lambda las provee por sí mismo; no son deriva. */
const RUNTIME_PROVIDED = new Set([
  'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV',
  // La inyecta el propio CDK para el runtime de Node, no es configuración de dominio.
  'NODE_OPTIONS',
  // Convención transversal de logging: la ponen todas las Lambdas aunque algún
  // servicio no la declare en su esquema.
  'SERVICE_NAME',
]);

/** Variables propias del entorno local, sin equivalente en Lambda. */
const COMPOSE_ONLY = new Set(['PORT', 'EVENT_BUS_DRIVER', 'KAFKA_BROKERS', 'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY', 'AWS_ENDPOINT_URL']);

const template = JSON.parse(readFileSync(TEMPLATE, 'utf8'));
const problems = [];
let checked = 0;

for (const resource of Object.values(template.Resources ?? {})) {
  if (resource.Type !== 'AWS::Lambda::Function') continue;
  const injected = resource.Properties?.Environment?.Variables ?? {};
  const service = injected.SERVICE_NAME;
  // Las Lambdas auxiliares (semilla, custom resources) no tienen esquema propio.
  if (typeof service !== 'string' || !existsSync(`services/${service}/src/config/env.ts`)) continue;

  checked += 1;
  const declared = declaredBy(service);

  for (const key of Object.keys(injected)) {
    if (!declared.has(key) && !RUNTIME_PROVIDED.has(key)) {
      problems.push(
        `${service}: la infraestructura inyecta '${key}', pero el servicio no lo lee. ` +
          `Se pierde en silencio.`,
      );
    }
  }
  for (const [key, hasFallback] of declared) {
    if (!(key in injected) && !hasFallback && !RUNTIME_PROVIDED.has(key)) {
      problems.push(`${service}: el servicio exige '${key}', pero la infraestructura no lo inyecta.`);
    }
  }
}

// ---------------------------------------------------------------- docker-compose
// La misma deriva vivía también aquí. Un gate que solo mira el CDK deja medio sistema
// sin cubrir: el entorno local es donde se prueba antes de desplegar.
const compose = readFileSync('docker-compose.yml', 'utf8');
for (const service of ['orders', 'kitchen', 'warehouse', 'market', 'ai-insights']) {
  const anchor = compose.indexOf(`SERVICE_NAME: ${service}`);
  if (anchor === -1) continue;
  const block = compose.slice(anchor, compose.indexOf('\n  # ', anchor) + 1 || compose.length);
  const declared = declaredBy(service);
  for (const m of block.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm)) {
    const key = m[1];
    if (!declared.has(key) && !RUNTIME_PROVIDED.has(key) && !COMPOSE_ONLY.has(key)) {
      problems.push(
        `${service} (docker-compose): se define '${key}', pero el servicio no lo lee.`,
      );
    }
  }
}

if (checked === 0) {
  console.error('✗ No se encontró ninguna Lambda con SERVICE_NAME en el template.');
  process.exit(1);
}
if (problems.length > 0) {
  console.error(
    `✗ Deriva entre infraestructura y servicios (${checked} Lambdas revisadas):\n` +
      problems.map((p) => '  ' + p).join('\n'),
  );
  process.exit(1);
}
console.log(
  `✔ Contrato de configuración coherente (${checked} Lambdas + docker-compose revisados)`,
);
