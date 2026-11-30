# Stufe 1: nur die Laufzeit-Abhängigkeiten installieren.
# Der Proxy der Hochschule wird von docker automatisch als Build-Argument durchgereicht.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Stufe 2: schlankes Laufzeit-Image ohne npm-Cache und ohne Tests.
FROM node:22-alpine
ARG APP_VERSION=1.0
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    PORT=3000
# Härtung nach dem Trivy-Scan: Systempakete auf den aktuellen Stand bringen und
# npm, npx, corepack und yarn entfernen. Zur Laufzeit braucht der Dienst nur node.
# Alle hohen Befunde des ersten Scans lagen in den Abhängigkeiten von npm.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm /tmp/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY src ./src
# Der Benutzer node (uid 1000) ist im Basis-Image vorhanden. Der Dienst schreibt nichts ins Dateisystem.
USER node
EXPOSE 3000
CMD ["node","src/server.js"]
