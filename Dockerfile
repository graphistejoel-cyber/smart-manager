# Exécution Node.js locale/alternative (la production prévue est Cloudflare Workers).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
USER node
EXPOSE 4000
CMD ["node","src/server.js"]
