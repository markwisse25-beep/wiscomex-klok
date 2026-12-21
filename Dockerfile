FROM node:22-slim
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3080
ENV DB_PATH=/app/data/wiscomex-klok.db

EXPOSE 3080
VOLUME ["/app/data"]

CMD ["node", "dist/index.js"]
