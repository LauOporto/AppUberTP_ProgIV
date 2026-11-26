/**
 * Trazas distribuidas con OpenTelemetry (Tema 6) → Grafana Cloud Tempo, por OTLP/HTTP.
 *
 * CÓMO SE CARGA: con `--import` en los scripts (`tsx watch --import ./src/instrumentation.ts src/server.ts` en
 * desarrollo, `node --import ./dist/instrumentation.js dist/server.js` en producción/Docker), NO como primer import
 * de server.ts. Motivo (ESM):
 *   - En ESM, Node resuelve y enlaza TODO el grafo de imports de server.ts antes de ejecutar la primera línea.
 *     Los hooks de carga (import-in-the-middle, que es lo que permite "parchear" express y pg cuando se importan
 *     desde ESM) se tienen que registrar ANTES de esa resolución; desde un import del mismo grafo ya es tarde.
 *   - `--import` ejecuta este módulo en un grafo separado y completo, ANTES de cargar server.ts: el SDK queda
 *     arrancado y los hooks registrados cuando se carguen express, pg y http.
 *   - Es la forma que documenta OpenTelemetry para ESM (doc/esm-support.md) y la que recomienda Node para
 *     registrar hooks (`module.register`). Con tsx funciona igual: tsx pasa `--import` a node y transpila este .ts.
 *
 * DESHABILITADO POR DEFECTO: si OTEL_EXPORTER_OTLP_ENDPOINT no está definido, este módulo solo valida la
 * configuración y termina. No registra hooks ni importa el SDK (los imports de abajo son dinámicos), así que no hay
 * costo por pedido ni mensajes en consola. Sin SDK, `@opentelemetry/api` responde con implementaciones no-op y el
 * logger simplemente no agrega `traceId`.
 *
 * Configuración: las variables ESTÁNDAR de OpenTelemetry, que el exportador OTLP lee por sí mismo
 * (OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_HEADERS, OTEL_EXPORTER_OTLP_PROTOCOL, OTEL_TRACES_SAMPLER...).
 * Se validan antes en config/envSchema.ts para que un error de tipeo corte el arranque con un mensaje claro.
 */
import { register } from 'node:module';
import { config } from './config/environment.js';
import { registerTracingShutdown } from './infrastructure/observability/tracing.js';

if (config.tracing.enabled) {
  // Hook de ESM: lo tiene que registrar este módulo, antes de que se cargue la aplicación (ver arriba).
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

  const [{ NodeSDK }, { HttpInstrumentation }, { ExpressInstrumentation, ExpressLayerType }, { PgInstrumentation }] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-express'),
    import('@opentelemetry/instrumentation-pg')
  ]);

  /** Pedidos que no vale la pena trazar: sondas y scrapes, que llegan cada pocos segundos y no dicen nada del negocio. */
  const NOT_TRACED = ['/health', '/ready', '/metrics'];

  const sdk = new NodeSDK({
    serviceName: config.tracing.serviceName,
    // Solo trazas. Las métricas van por Prometheus (GET /metrics/prometheus) y los logs por stdout → Alloy → Loki:
    // pasar listas vacías evita que el SDK arme por defecto exportadores OTLP de métricas y de logs.
    metricReaders: [],
    logRecordProcessors: [],
    // Instrumentaciones INDIVIDUALES y no `auto-instrumentations-node`: ese meta-paquete trae ~40 instrumentaciones
    // (redis, mongodb, aws-sdk, ...) que esta API no usa; con tres alcanza y el arranque es más liviano.
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: request => NOT_TRACED.some(path => request.url?.startsWith(path))
      }),
      new ExpressInstrumentation({
        // Sin un span por cada middleware (helmet, cors, json, logger...): en una traza de 26 spans medida localmente,
        // 9 eran middlewares que tardan microsegundos. Quedan el router, el handler y las consultas, que es lo que
        // explica dónde se va el tiempo; y la traza ocupa menos cuota en Grafana Cloud.
        ignoreLayersType: [ExpressLayerType.MIDDLEWARE]
      }),
      new PgInstrumentation({
        // Solo consultas que ocurren DENTRO de una traza (un pedido HTTP). Sin esto, el barredor de ofertas, que
        // consulta la base cada segundo fuera de cualquier pedido, generaría una traza suelta por consulta.
        requireParentSpan: true,
        // Por defecto (false) los VALORES de los parámetros no se envían: pueden tener emails o hashes.
        enhancedDatabaseReporting: false
      })
    ]
  });
  sdk.start();

  // El apagado ordenado (startServer.ts) llama a esto para mandar las trazas que quedan en el buffer.
  registerTracingShutdown(() => sdk.shutdown());

  // Una línea JSON con el mismo formato que el logger (no se importa el logger acá para no cargarlo antes de tiempo).
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      message: `Trazas OpenTelemetry habilitadas: exportando por OTLP a ${new URL(config.tracing.endpoint!).origin}`,
      context: 'Tracing',
      data: { serviceName: config.tracing.serviceName }
    })
  );
}
