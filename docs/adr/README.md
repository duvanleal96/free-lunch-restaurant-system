# Architecture Decision Records

Decisiones estructurales del sistema, con su contexto, alternativas evaluadas y consecuencias
—incluidas las negativas. Formato: [MADR](https://adr.github.io/madr/) simplificado.

| ADR | Decisión | Estado |
|---|---|---|
| [0001](0001-serverless-sobre-contenedores.md) | Serverless (Lambda) sobre contenedores en VM | Aceptada |
| [0002](0002-bus-de-eventos.md) | SQS FIFO como bus, detrás de un puerto `EventBus` | Aceptada |
| [0003](0003-arquitectura-hexagonal.md) | Hexagonal (ports & adapters) en cada microservicio | Aceptada |
| [0004](0004-persistencia-dynamodb.md) | DynamoDB, una tabla por microservicio | Aceptada |
| [0005](0005-saga-coreografiada.md) | Saga coreografiada con compensación | Aceptada |
| [0006](0006-realtime-polling.md) | Tiempo real por polling de 2 s | Aceptada |
| [0007](0007-estrategia-de-ia.md) | IA: cálculo determinista, LLM solo narra | Aceptada |
