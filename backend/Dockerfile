# Imagen del backend (TEMA 1: Docker). Contexto de build: la RAÍZ del repo (docker-compose.yml usa `context: .`).
# Es un monorepo con npm workspaces: el único lockfile válido es el de la raíz, por eso se copia ese y se instala
# solo el workspace `backend` (-w backend). Instalar con el package-lock.json de backend/ daría versiones distintas
# a las que se probaron.
#
# Etapas (multi-stage): `deps` instala todo (incluye devDependencies para compilar y para tsx), `build` compila
# TypeScript, `tools` sirve para correr migraciones y seed (usa tsx), y `runner` es la imagen final: solo
# dependencias de producción + JavaScript compilado, con usuario sin privilegios.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend --include-workspace-root=false --no-audit --no-fund

FROM deps AS build
COPY backend backend
RUN npm run build -w backend

# Migraciones y datos de prueba (`npm run setup`) dentro de Docker: los scripts son TypeScript y corren con tsx.
FROM build AS tools
WORKDIR /app/backend
# Sin root también acá: el contenedor de migraciones solo lee los scripts y habla con PostgreSQL por red.
USER node
CMD ["npm", "run", "setup"]

FROM node:22-alpine AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend --include-workspace-root=false --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/backend/dist backend/dist
# Las migraciones SQL las lee /ready (¿hay pendientes?) y la especificación la sirve /docs.
COPY backend/db backend/db
COPY backend/openapi.yaml backend/
WORKDIR /app/backend
# No correr como root: si alguien explota el proceso, no tiene permisos sobre el contenedor.
USER node
EXPOSE 3000
# `node` directo (no `npm start`): así SIGTERM le llega al proceso y funciona el apagado ordenado (Bloque 3).
# --import: carga primero las trazas de OpenTelemetry (no-op si OTEL_EXPORTER_OTLP_ENDPOINT no está definido).
# Ver src/instrumentation.ts por qué tiene que ser un --import y no el primer import de server.ts.
CMD ["node", "--import", "./dist/instrumentation.js", "dist/server.js"]
