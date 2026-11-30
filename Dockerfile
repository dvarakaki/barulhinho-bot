FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ENV NODE_ENV=production PORT=3000 AUTH_DIR=/app/dados/whatsapp-auth
# A sessão do WhatsApp precisa sobreviver a reinícios: monte um volume aqui.
VOLUME ["/app/dados"]
EXPOSE 3000
CMD ["node", "src/main.ts"]
