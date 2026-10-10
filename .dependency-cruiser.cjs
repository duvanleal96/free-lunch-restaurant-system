module.exports = {
  forbidden: [
    {
      name: 'domain-no-infrastructure',
      severity: 'error',
      comment: 'ADR-0003: src/domain/ no puede importar SDKs, node:* ni la capa de infraestructura.',
      from: { path: '(^|/)src/domain/' },
      to: {
        path: '(^|/)src/infrastructure/|^node:|node_modules/(@aws-sdk|@google/genai)',
      },
    },
    {
      name: 'application-no-sdk',
      severity: 'error',
      comment: 'ADR-0003: los casos de uso hablan con puertos, nunca con SDKs concretos.',
      from: { path: '(^|/)src/application/' },
      to: { path: 'node_modules/(@aws-sdk|@google/genai)' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.base.json' },
  },
};
