# Bikini Bottom News, Frontend
# Stufe 1 stellt die statischen Dateien zusammen und prüft das Skript,
# Stufe 2 liefert sie mit Nginx ohne Root-Rechte aus.

FROM node:22-alpine AS zusammenstellen
ARG APP_VERSION=1.0
WORKDIR /quelle
COPY index.html styles.css app.js ./
COPY assets ./assets
# Syntaxprüfung des Skripts, danach Versionsnummer in die Adressen von CSS und JS
# eintragen (damit Browser nach einem Update frische Dateien laden) und version.json erzeugen
RUN node --check app.js \
 && mkdir -p /ausgabe/assets \
 && sed "s/__APP_VERSION__/${APP_VERSION}/g" index.html > /ausgabe/index.html \
 && cp styles.css app.js /ausgabe/ \
 && cp -R assets/. /ausgabe/assets/ \
 && printf '{"version":"%s","built":"%s"}\n' "${APP_VERSION}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /ausgabe/version.json \
 && chmod -R a+rX /ausgabe

FROM nginxinc/nginx-unprivileged:1.29-alpine
ARG APP_VERSION=1.0
LABEL org.opencontainers.image.title="bbn-frontend" \
      org.opencontainers.image.description="Weboberfläche der Bikini Bottom News" \
      org.opencontainers.image.version="${APP_VERSION}"
# Mitgelieferte Beispielseiten entfernen, eigene Konfiguration und Seite einspielen
USER root
# Härtung nach dem Trivy-Scan: Der erste Scan fand veraltete Systempakete im
# Basis-Image (1 kritischer und 56 hohe Befunde). apk upgrade bringt sie auf den
# aktuellen Stand. curl wird zur Laufzeit nicht gebraucht und entfällt ganz.
RUN apk upgrade --no-cache \
 && (apk del --no-cache curl || true) \
 && rm -rf /usr/share/nginx/html/*
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=zusammenstellen /ausgabe/ /usr/share/nginx/html/
RUN chmod 0644 /etc/nginx/conf.d/default.conf
# Das Basis-Image nutzt den Benutzer nginx mit der uid 101
USER 101
EXPOSE 8080
