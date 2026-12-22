# syntax=docker/dockerfile:1

# --ignore-scripts: Die nativen Pakete bringen fertige Dateien mit, gebaut werden muss nichts.

# --- Weboberfläche bauen -------------------------------------------------
FROM node:24-bookworm-slim AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace frontend --ignore-scripts --no-audit --no-fund
COPY frontend frontend
RUN npm run build

# --- Pakete für den Server -----------------------------------------------
FROM node:24-bookworm-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace backend --omit=dev --ignore-scripts --no-audit --no-fund

# --- Fertiges Image ------------------------------------------------------
FROM node:24-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
WORKDIR /app
COPY --from=packages /app/node_modules node_modules
COPY package.json docker-entrypoint.sh ./
COPY backend backend
COPY --from=frontend /app/frontend/dist frontend/dist
# Datenbank, Wörterbuch und das Geheimnis für die Anmeldung
RUN mkdir /data && chown node:node /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
WORKDIR /app/backend
# Wird in den Server-Einstellungen neben der Version angezeigt
ARG APP_COMMIT=""
ENV APP_COMMIT=$APP_COMMIT
# Wechselt vor dem Start zum Nutzer node
ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
CMD ["node", "--import", "tsx", "src/server/main.ts"]
