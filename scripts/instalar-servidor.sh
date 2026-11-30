#!/usr/bin/env bash
# Instala (ou atualiza) o Barulhinho num servidor Ubuntu/Debian: Oracle Cloud, Google Cloud, VPS...
# Deixa o bot rodando como serviço do systemd: liga com o servidor e religa sozinho se cair.
#
#   curl -fsSL https://raw.githubusercontent.com/dvarakaki/barulhinho-bot/main/scripts/instalar-servidor.sh | sudo bash
#
# Rodar de novo atualiza o código para a última versão da branch main e reinicia o bot (a sessão é mantida).
set -euo pipefail

REPO="${REPO:-https://github.com/dvarakaki/barulhinho-bot.git}"
BRANCH="${BRANCH:-main}"
APP_DIR=/opt/barulhinho
DATA_DIR=/var/lib/barulhinho
ENV_FILE=/etc/barulhinho.env
SERVICE=barulhinho
RUN_USER=barulhinho
NODE_MAJOR=24

if [ "$(id -u)" -ne 0 ]; then
  echo "Rode com sudo:  curl -fsSL ... | sudo bash" >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive

echo "==> Instalando pacotes do sistema (git, ffmpeg)"
apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl git ffmpeg

node_major() { command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' || echo 0; }

if [ "$(node_major)" -lt "$NODE_MAJOR" ]; then
  echo "==> Instalando Node.js $NODE_MAJOR (NodeSource)"
  # Baixa o instalador para um arquivo: com "curl | bash" uma falha de rede passaria despercebida
  # e o apt instalaria o Node antigo do Ubuntu.
  setup=$(mktemp)
  curl -fsSL --retry 3 --retry-delay 5 "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o "$setup"
  bash "$setup"
  rm -f "$setup"
  apt-get install -y nodejs
fi
if [ "$(node_major)" -lt "$NODE_MAJOR" ] || ! command -v npm >/dev/null 2>&1; then
  echo "ERRO: não consegui instalar o Node.js $NODE_MAJOR (veio $(node -v 2>/dev/null || echo 'nenhum'))." >&2
  echo "Confira a internet da máquina (acesso a deb.nodesource.com) e rode o comando de novo." >&2
  exit 1
fi
NODE_BIN="$(command -v node)"

# Máquinas com pouca RAM (ex.: VM.Standard.E2.1.Micro, 1 GB): um swap evita o FFmpeg ser morto por falta de memória.
MEM_MB="$(awk '/MemTotal/ { print int($2 / 1024) }' /proc/meminfo)"
if [ "$MEM_MB" -lt 2000 ] && [ -z "$(swapon --show --noheadings)" ]; then
  echo "==> Criando swap de 2 GB (a máquina tem ${MEM_MB} MB de RAM)"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! id -u "$RUN_USER" >/dev/null 2>&1; then
  echo "==> Criando o usuário de sistema '$RUN_USER'"
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$RUN_USER"
fi
mkdir -p "$DATA_DIR/dados"
chown -R "$RUN_USER:$RUN_USER" "$DATA_DIR"

echo "==> Baixando o código ($BRANCH)"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  git -C "$APP_DIR" reset --quiet --hard "origin/$BRANCH"
else
  git clone --quiet --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
echo "==> Instalando dependências"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)

if [ ! -f "$ENV_FILE" ]; then
  echo "==> Criando $ENV_FILE"
  CONCURRENCY=$(( $(nproc) >= 2 ? 2 : 1 ))
  cat > "$ENV_FILE" <<EOF
# Configuração do Barulhinho (veja .env.example no repositório). Depois de mudar: sudo systemctl restart $SERVICE
AUTH_DIR=$DATA_DIR/dados/whatsapp-auth
CONCURRENCY=$CONCURRENCY
STICKER_PACK=Barulhinho
STICKER_PUBLISHER=barulhinho-bot
MAX_SOUND_SECONDS=30
EOF
  chmod 640 "$ENV_FILE"
  chgrp "$RUN_USER" "$ENV_FILE"
fi

echo "==> Configurando o serviço '$SERVICE'"
cat > "/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=Barulhinho - bot de figurinha com som para WhatsApp
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
Group=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
ExecStart=$NODE_BIN src/main.ts --sem-site
Restart=always
RestartSec=10
# Proteções básicas: o bot só escreve na pasta de dados e no /tmp.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet "$SERVICE"
systemctl restart "$SERVICE"

cat <<EOF

✅ Barulhinho instalado e rodando.

Primeira vez? Veja o QR para conectar o WhatsApp (Ctrl+C para sair quando aparecer "conectado"):
  sudo journalctl -u $SERVICE -f -o cat

Comandos úteis:
  sudo systemctl status $SERVICE     # está rodando?
  sudo systemctl restart $SERVICE    # reiniciar
  sudo journalctl -u $SERVICE -n 50 -o cat   # últimas linhas do log
  sudo nano $ENV_FILE                # configuração
Para atualizar, rode de novo o mesmo comando de instalação.
EOF
