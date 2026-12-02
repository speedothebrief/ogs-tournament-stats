# syntax=docker/dockerfile:1

# Build the single-file app from src/ (same steps as ./build.sh).
FROM node:lts-alpine AS build
WORKDIR /src
COPY build.sh VERSION ./
COPY src/ ./src/
# The commit shown on the page and in /api/health. CI passes the full SHA; without it the label says "dev".
ARG GIT_SHA=dev
ARG BUILD_DATE=
ENV GIT_SHA=$GIT_SHA BUILD_DATE=$BUILD_DATE
RUN apk add --no-cache bash && bash build.sh

# Runtime image: Node LTS, no extra npm packages.
FROM node:lts-alpine
WORKDIR /app
COPY server/package.json ./
COPY server/*.js ./
COPY --from=build /src/ogs-tournament-stats.html /src/version.json ./
ENV NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/data \
    STATIC_DIR=/app \
    CACHE_CAP_GB=10
RUN mkdir -p /data
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Runs as root so a Synology bind-mounted /data folder is writable without extra permission steps.
CMD ["node", "server.js"]
