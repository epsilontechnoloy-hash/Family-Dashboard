FROM node:20-alpine
WORKDIR /app

# npm ci installs exactly what package-lock.json pins — the same tree CI tested —
# instead of re-resolving version ranges on every build.
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

# Run as the image's unprivileged `node` user (uid 1000). /app/data and
# /app/backups are bind mounts from the host, so the host folders must be owned
# by that uid — see the chown step in the README.
RUN mkdir -p /app/data /app/backups && chown -R node:node /app/data /app/backups
USER node

EXPOSE 3001
CMD ["node", "server.js"]
