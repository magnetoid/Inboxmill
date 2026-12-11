# One image for both the web app and the worker.
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Placeholder values so the build can run; the real ones come from the environment at start.
RUN DATABASE_URL=postgres://build:build@localhost:5432/build \
    APP_URL=http://localhost:3000 \
    APP_SECRET=build-only-placeholder-build-only-placeholder \
    pnpm build \
 && cp -r .next/static .next/standalone/.next/static \
 && mkdir -p public \
 && cp -r public .next/standalone/public

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app ./
# Uploaded pictures and videos. Keep this folder on a volume, or they are lost with the container.
ENV MEDIA_DIR=/data/media
RUN mkdir -p /data/media && chown -R node:node /data
VOLUME /data
USER node
EXPOSE 3000
# Bring the database up to date, then start the web app. The worker overrides this command.
CMD ["sh", "scripts/start.sh"]
