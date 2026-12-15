# One image for the app, the setup job and the vehicle registry mock.
# Build context is the repository root (see docker-compose.yml).
FROM node:22-slim
WORKDIR /srv/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev
COPY app/ ./
COPY seed-data/ /srv/seed-data/
ENV SEED_DATA_DIR=/srv/seed-data \
    NODE_ENV=production
CMD ["node", "src/server.js"]
