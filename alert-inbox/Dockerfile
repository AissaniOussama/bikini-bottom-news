# Stufe 1: Quelltext zusammenstellen und die Tests ausführen.
# Schlägt ein Test fehl, entsteht kein Image.
FROM node:22-alpine AS pruefung
WORKDIR /app
COPY package.json package-lock.json ./
# Der Dienst hat keine Abhängigkeiten. npm ci prüft nur, dass package.json
# und package-lock.json zusammenpassen, und lädt nichts herunter.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY test ./test
RUN node --test

# Stufe 2: schlankes Laufzeit-Image, nur der Quelltext, keine Tests.
FROM node:22-alpine
ARG APP_VERSION=1.0
ENV NODE_ENV=production \
    PORT=8080 \
    APP_VERSION=${APP_VERSION}
# Härtung nach dem Trivy-Scan: Systempakete auf den aktuellen Stand bringen und
# npm, npx, corepack und yarn entfernen. Zur Laufzeit braucht der Dienst nur node.
# Alle hohen Befunde des ersten Scans lagen in den Abhängigkeiten von npm.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm /tmp/*
WORKDIR /app
COPY --from=pruefung --chown=node:node /app/package.json ./package.json
COPY --from=pruefung --chown=node:node /app/src ./src
# Benutzer node hat die uid 1000, passend zu runAsNonRoot im Cluster.
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
