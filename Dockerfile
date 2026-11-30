FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
# A sessão do WhatsApp fica em /app/dados: monte um volume aí (Railway: Volume em /app/dados;
# Docker: -v barulhinho-dados:/app/dados), senão o QR precisa ser escaneado a cada reinício.
ENV NODE_ENV=production PORT=3000 AUTH_DIR=/app/dados/whatsapp-auth
EXPOSE 3000
# Só o bot. Com ADMIN_TOKEN definido, abre também /admin (QR) e /health.
CMD ["node", "src/main.ts", "--sem-site"]
