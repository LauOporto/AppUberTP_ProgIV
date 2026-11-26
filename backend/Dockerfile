FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY openapi.yaml ./

RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --only=production

COPY --from=builder /app/dist ./dist
COPY openapi.yaml ./
# Migraciones SQL: las lee el ejecutor de migraciones en tiempo de ejecución
COPY db ./db

EXPOSE 3000

# --import: carga primero las trazas de OpenTelemetry (no-op si OTEL_EXPORTER_OTLP_ENDPOINT no está definido).
# Ver src/instrumentation.ts por qué tiene que ser un --import y no el primer import de server.ts.
CMD ["node", "--import", "./dist/instrumentation.js", "dist/server.js"]
