# DEPLOYMENT.md — Estrategia de despliegue

Objetivo: **URL pública funcionando con costo facturado USD 0.00.**

---

## 1. Topología

| Componente | Dónde | Costo |
|---|---|---|
| 5 microservicios (Lambda) | AWS `us-east-1` | $0 — Always Free |
| Colas FIFO + DLQ | Amazon SQS | ~$0.80 — ver nota abajo |
| Topic de eventos | Amazon SNS FIFO | < $0.02 |
| 5 tablas | DynamoDB on-demand | ~$0.02–0.15 — ver nota |
| API pública | API Gateway HTTP API | 1M req/mes gratis 12 meses · ver ADR-0006 |
| Dashboard | Vercel | $0 — Hobby |
| IA | Google Gemini | $0 — tier gratuito |
| CI/CD | GitHub Actions | $0 — repos privados: 2.000 min/mes |
| Secretos | SSM Parameter Store (Standard) | $0 |

> ### ⚠️ Corrección: DynamoDB on-demand no entra en el Always Free por request
>
> Este documento daba DynamoDB en $0.00. **Es inexacto.** El Always Free cubre 25 GB de
> **almacenamiento**, y las 25 RCU/WCU gratuitas aplican a capacidad **aprovisionada**, no
> al modo on-demand que usa este proyecto. En on-demand **se cobra desde la primera
> request de lectura o escritura**.
>
> A volumen de demo son centavos, pero junto con el long-polling de SQS es el costo que
> más fácilmente se acerca a la alarma de USD 1.00 si se abusa de las pruebas de carga.
> Por eso `docs/output/qa/performance-strategy.md` acota `burst-500` a 2-3 ejecuciones
> al mes.

> ### ⚠️ Corrección: SQS no sale gratis, y no por el tráfico
>
> La estimación inicial de este documento daba SQS en $0.00 asumiendo que solo contaba el
> tráfico real. **Es incorrecto.** Un *event source mapping* de Lambda mantiene ~5 long-polls
> permanentes de 20 s por cola, **aunque no llegue un solo mensaje**:
>
> ```
> 5 pollers × 3 polls/min × 60 × 24 × 30  =   648.000 ReceiveMessage/mes por cola
> × 4 colas                               = 2.592.000
> Always Free cubre                       = 1.000.000
> Exceso facturable 1.592.000 × $0.50/M   =      $0.80/mes
> ```
>
> Es el mayor costo del sistema y el único que roza el presupuesto. **El costo real de
> serverless no es el tráfico: es estar encendido.**
>
> **Mitigación sin tocar código:** `cdk deploy --context eventSourcesEnabled=false` deja los
> event sources creados pero apagados. Entre demos la cuenta queda en **$0.00 exacto**, y la
> API pública y el dashboard siguen respondiendo; solo se pausa el consumo de eventos.
> Se reenciende con `--context eventSourcesEnabled=true`.

**Región `us-east-1`:** menor latencia hacia `recruitment.alegra.com` y la que primero recibe
funcionalidad nueva. Todo en una sola región — multi-región no aporta nada aquí y complica.

## 1.1 Qué cuenta de AWS usar

**Una cuenta personal creada para el reto.** No la cuenta de un empleador: un proyecto
personal no debe vivir en infraestructura corporativa, ni por política ni por seguridad.

Las cuentas nuevas (posteriores a julio de 2025) entran en el **Free Plan**:

| | |
|---|---|
| Crédito inicial | USD 100, ampliable a 200 con las actividades de onboarding |
| Duración | 6 meses, o hasta agotar el crédito |
| Always Free | Aplica igual: Lambda, SQS, DynamoDB, CloudWatch |
| Verificación | Requiere tarjeta; se hace una retención temporal de ~USD 1 |

Para este sistema el consumo estimado es de **USD 0.05–0.90/mes**, así que el crédito
cubre el despliegue durante toda la vida útil del reto con un margen enorme. Los
guardrails de la §3 (budget en USD 1, lista de servicios vetados, Lambdas fuera de VPC)
siguen siendo la red de seguridad.

> **Si la cuenta se cierra a los 6 meses**, el despliegue desaparece con ella. Para un
> proceso de selección es irrelevante, pero conviene saberlo antes de enlazar la URL en
> un portafolio de largo plazo.

## 1.2 Procedimiento

```bash
# 1. Perfil separado. NUNCA el corporativo.
aws configure --profile free-lunch
export AWS_PROFILE=free-lunch

# 2. Fija la cuenta esperada: el script aborta si no coincide.
export FREE_LUNCH_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)

# 3. Despliega. La clave de Gemini es opcional.
ALERT_EMAIL=tu@correo.com GEMINI_API_KEY=AIza... pnpm deploy
```

`pnpm deploy` hace seis cosas **en este orden**, que no es casual:

1. **Verifica en qué cuenta estás** y aborta si no es la esperada
2. **Crea el presupuesto de USD 1 ANTES de desplegar** — una alarma creada después avisa tarde
3. Guarda la clave de Gemini en SSM cifrada
4. Hace el bootstrap del CDK si falta
5. Despliega los 4 stacks **con los consumidores apagados**
6. Lee la URL pública y corre un smoke test

### Por qué los consumidores arrancan apagados

El long-polling de SQS se paga **por estar encendido, no por el tráfico**: 4 colas ×
~648.000 `ReceiveMessage` al mes aunque no llegue un solo mensaje. Es el mayor costo del
sistema. Encenderlos solo durante la demo deja la factura en centavos:

```bash
pnpm demo:on     # antes de que el evaluador pruebe
pnpm demo:off    # al terminar
```

La API pública responde en ambos modos. Con los consumidores apagados los pedidos se
aceptan (202) pero no se preparan, así que **no olvides `demo:on` antes de compartir la URL**.

### Qué esperar en la factura

Con una cuenta en plan de pago —las cuotas Always Free aplican igual— y los consumidores
encendidos solo durante las pruebas, el gasto esperado es de **centavos al mes**. Si se
dejan encendidos las 24 h, sube a **~USD 0.90/mes** por el long-polling.

---

## 2. Servicios prohibidos en este proyecto

Cada uno rompería el objetivo de costo por sí solo. Esta lista se revisa en cada PR que toque `infra/`:

| Servicio | Por qué está vetado |
|---|---|
| **NAT Gateway** | ~$32/mes. Las Lambdas van **fuera de VPC** — no la necesitan |
| **Application Load Balancer** | ~$16/mes. Las Function URLs son gratis |
| **RDS / Aurora** | Sin free tier permanente |
| **Amazon MSK** | ~$150/mes ([ADR-0002](adr/0002-bus-de-eventos.md)) |
| **API Gateway (REST/WS)** | Free tier solo 12 meses ([ADR-0006](adr/0006-realtime-polling.md)) |
| **ECS / Fargate** | Sin free tier |
| **ElastiCache** | Sin free tier |

> Las Lambdas **no se despliegan en una VPC**. Es el error de costo más frecuente en proyectos
> serverless: en cuanto una Lambda entra a una VPC privada y necesita salir a internet
> (la API de la plaza), exige un NAT Gateway y el costo se dispara.

## 3. Infraestructura como código — AWS CDK

```
infra/
├── bin/app.ts
└── lib/
    ├── messaging-stack.ts    # SNS FIFO + 4 colas FIFO + DLQs
    ├── data-stack.ts         # 5 tablas DynamoDB + TTL + GSIs
    ├── services-stack.ts     # 5 microservicios: Lambdas, IAM, Function URLs
    └── observability-stack.ts# alarmas, budget, retención de logs
```

**CDK sobre Serverless Framework** porque es TypeScript real (mismo lenguaje que los servicios),
no exige registro ni licencia, y permite escribir *constructs* reutilizables: cada microservicio
se declara con el mismo `MicroserviceConstruct`, lo que fuerza consistencia en IAM, logs y DLQ.

**IAM de mínimo privilegio por función.** No hay un rol compartido: la función de `kitchen`
no puede tocar la tabla `inventory`. El aislamiento entre microservicios se hace cumplir en
la infraestructura (ADR-0004).

## 4. Pipeline

```
push a main
  └─▶ lint · typecheck · dependency-cruiser (frontera del dominio)
      └─▶ tests unitarios + integración (DynamoDB Local) · cobertura ≥ 80 %
          └─▶ verificación anti-framework: falla si aparece express/nest/fastify/koa/hapi
              └─▶ cdk diff  →  cdk deploy   (OIDC, sin credenciales de larga vida)
                  └─▶ smoke test contra el despliegue real
                      └─▶ deploy del frontend en Vercel
```

**Quality gates bloqueantes:** cobertura < 80 % · violación de la frontera del dominio ·
aparición de un framework HTTP · fallo del smoke test (dispara rollback).

## 5. Guardrails de costo — se configuran el día 1, no al final

- [ ] **AWS Budget** con alerta por correo en **USD 1.00**
- [ ] Alarma de facturación en CloudWatch
- [ ] Retención de logs **7 días** en todos los grupos (por defecto es "para siempre")
- [ ] `reservedConcurrency` por función — un bucle infinito no puede vaciar el free tier
- [ ] DynamoDB **on-demand** (sin capacidad provisionada ociosa)
- [ ] Lambdas **fuera de VPC**
- [ ] Revisión manual del `cdk diff` en cada PR que toque `infra/`

## 6. Entornos

| Entorno | Dónde | Para qué |
|---|---|---|
| **local** | `docker-compose up` → LocalStack + Redpanda + 5 servicios | Desarrollo y tests de integración, sin tocar AWS |
| **prod** | AWS `us-east-1` | La URL que se entrega |

Sin entorno de staging: no lo justifica un reto de 7 días, y duplicaría el consumo de free tier.
El `docker-compose` cumple el papel de entorno de verificación previo.

## 7. Operación de la demo

- `POST /admin/reset` devuelve el inventario a 5 unidades por ingrediente y limpia los datos,
  para que el evaluador encuentre siempre un estado limpio.
- Datos semilla idempotentes: un redespliegue **no** reinicia el inventario.
- El sistema no duerme: Lambda no tiene inactividad (a diferencia de los free tiers de
  Render o Fly.io). La URL responde igual al día 1 que al día 30.

## 8. Checklist de entrega

- [ ] `cdk deploy` reproducible desde cero en una cuenta AWS limpia
- [ ] URL pública del dashboard, verificada desde una red externa
- [ ] `POST /admin/reset` funcionando
- [ ] IA respondiendo con datos reales **en el despliegue**, no solo en local
- [ ] Budget alarm activa y verificada
- [ ] Costo facturado confirmado en USD 0.00 en Cost Explorer
- [ ] Repositorio privado con `scouting@alegra.com` como colaborador
- [ ] README con arranque local en un solo comando
