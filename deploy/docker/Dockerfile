FROM node:20-alpine AS builder
WORKDIR /app
COPY Toonflow-app/package*.json ./
RUN npm install --legacy-peer-deps
COPY Toonflow-app/ ./
RUN npm run build

FROM node:20-alpine
WORKDIR /app
COPY --from=builder /app/build ./build
COPY --from=builder /app/data ./data
COPY --from=builder /app/package*.json ./
RUN npm install --production --legacy-peer-deps

EXPOSE 3000
CMD ["node", "data/serve/app.js"]
