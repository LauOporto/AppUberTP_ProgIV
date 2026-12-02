# Imagen del frontend (TEMA 1: Docker). Contexto de build: la RAÍZ del repo (lockfile único del workspace).
# Se compila con Vite y se sirve con nginx, que además hace de proxy hacia el backend: el navegador habla con un
# solo origen (sin CORS) y el WebSocket de Socket.IO pasa por el mismo puerto.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w frontend --include-workspace-root=false --no-audit --no-fund
COPY frontend frontend
# "/" = mismo origen: nginx reenvía /socket.io al backend.
ARG VITE_SOCKET_URL=/
ENV VITE_SOCKET_URL=${VITE_SOCKET_URL}
# Herramientas de prueba en el build (botón "Dev": ubicación simulada). docker-compose.yml lo pasa en true.
ARG VITE_DEV_TOOLS=false
ENV VITE_DEV_TOOLS=${VITE_DEV_TOOLS}
RUN npm run build -w frontend

# nginx-unprivileged: corre como usuario sin privilegios (no root) y escucha en el 8080 en lugar del 80.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 8080
# La imagen ya corre como nginx (uid 101); se declara explícito para que quede a la vista (y lo verifique Semgrep).
USER 101
