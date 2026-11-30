# Barulhinho 🔊

![Node.js 22.18+](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![FFmpeg](https://img.shields.io/badge/FFmpeg-007808?logo=ffmpeg&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp-25D366?logo=whatsapp&logoColor=white)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-green)](LICENSE)

Bot de WhatsApp para grupo: alguém posta um vídeo com a legenda **`/som`** e o bot responde no grupo
com a **figurinha animada com som** daquele vídeo.

```
você (no grupo):  [vídeo]  legenda: /som
bot:              ⏳ … 🔊 [figurinha com som]
```

## Montando o grupo (passo a passo)

1. **Escolha o número do bot.** O bot é um "aparelho conectado" de um número de WhatsApp (igual ao WhatsApp Web).
   O ideal é um chip/número só para ele. Dá para usar o seu próprio número, mas aí as figurinhas saem "de você".
2. **Ligue o bot** no computador/servidor (precisa de [Node.js 22.18+](https://nodejs.org) e [FFmpeg](https://ffmpeg.org) no PATH):
   ```powershell
   git clone https://github.com/dvarakaki/barulhinho-bot.git
   cd barulhinho-bot
   npm install
   npm start
   ```
3. **Escaneie o QR** que aparece no terminal com o celular desse número:
   WhatsApp › Aparelhos conectados › Conectar aparelho. Só precisa fazer isso uma vez (a sessão fica em `dados/`).
4. **Crie o grupo** no WhatsApp e **adicione o número do bot** como participante.
5. No grupo, **poste um vídeo com a legenda `/som`**. O bot reage com ⏳ e responde com a figurinha com som (🔊).
   Também funciona respondendo a um vídeo já postado com `/som`.

O bot precisa ficar ligado (computador ou servidor rodando `npm start`) para responder.
Qualquer pessoa do grupo pode usar `/som`; há um limite de 6 pedidos por pessoa e 30 por grupo a cada 5 minutos.

### Hospedar na nuvem (sem depender do PC)

- [**Oracle Cloud (grátis)**](docs/DEPLOY-ORACLE.md): máquina Always Free + um comando que instala tudo e deixa o bot como serviço.
  O mesmo script ([`scripts/instalar-servidor.sh`](scripts/instalar-servidor.sh)) serve para qualquer VPS Ubuntu/Debian.
- [**Railway (pago, ~US$ 5/mês)**](docs/DEPLOY-RAILWAY.md): deploy direto do GitHub, com o QR numa página protegida por senha.

### Deixar ligado sempre (Windows)

Depois de escanear o QR uma vez, instale a tarefa que liga o bot quando você entra no Windows e o religa se ele cair:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\instalar-inicializacao.ps1
```

- Log: `dados\bot.log`.
- Para parar e remover: rode o mesmo comando com `-Remover`.
- Com a tarefa ligada, **não rode `npm start` ao mesmo tempo**: duas cópias com a mesma sessão derrubam uma à outra.
- Se o PC dormir, o bot para e reconecta sozinho ao acordar. Se o celular desconectar o aparelho, o log vai pedir
  um QR novo: remova a tarefa, rode `npm run site`, escaneie em `/admin` e instale a tarefa de novo.

> Opcional: `npm run site` sobe junto um site em `http://localhost:3000` onde dá para subir um vídeo pelo navegador.
> Não é necessário para o grupo.

## Como a figurinha com som funciona

Não existe um arquivo que o WhatsApp importe como "figurinha com som". Ela é uma **mensagem**:
um WebP animado 512×512 (a imagem) com um áudio Ogg/Opus (o som) embutido.

```
Message
 └─ 134 FutureProofMessage
      └─ 1 Message
           └─ 26 StickerMessage   (WebP animado)
                └─ 26 AudioMessage (Ogg/Opus + streamingSidecar)
```

O Baileys ainda não conhece os campos 134 e 26 do StickerMessage, então os bytes são montados à mão
em [`src/whatsapp/sound-sticker.ts`](src/whatsapp/sound-sticker.ts). O formato vem de engenharia reversa
(não é oficial) e pode mudar. Por isso o site **envia** a figurinha pelo número do bot, além de oferecer os arquivos.

## Estrutura

```
src/
  core/                 conversão (sem WhatsApp, reutilizada pelo site e pelo bot)
    convert.ts          vídeo → WebP animado + Ogg/Opus (+ MP4), dentro dos limites do WhatsApp
    ffmpeg.ts           execução do FFmpeg/ffprobe, pastas temporárias, checagem de encoders
    webp.ts             nome do pacote (EXIF) e leitura do WebP
    time.ts             "0:05", "0:05-0:12"…
    queue.ts            fila de conversões e limite de pedidos
  whatsapp/
    connection.ts       conexão Baileys (QR, reconexão, sessão)
    sound-sticker.ts    monta e envia a mensagem de figurinha com som
  bot/
    commands.ts         /som, /fig, /ajuda
    handler.ts          acha o vídeo (na mensagem ou na citada), converte e responde
  web/
    server.ts           API do site + página /admin (QR)
  main.ts               sobe site + bot
  cli.ts                converte um arquivo local (teste)
public/                 página do site (HTML/CSS/JS puro, sem build)
test/                   testes (node --test)
```

### Pipeline de conversão

1. `ffprobe` lê o vídeo (resolução, duração, se tem áudio).
2. Em paralelo:
   - áudio do trecho → **Ogg/Opus mono 48 kHz, 64 kbit/s**, com fade nas pontas, e detecção de silêncio;
   - MP4 512×512 (H.264 + AAC) para baixar;
   - vídeo enquadrado em 512×512 a até 15 fps (intermediário).
3. Estima o tamanho com 3 amostras curtas e escolhe o melhor "degrau" de qualidade (fps, qualidade, resolução)
   que cabe no limite: **1 MB com som** (até 30 s) ou **500 KB sem som** (até 10 s).
4. Grava nome do pacote/autor no EXIF do WebP.

## Rodando

Requisitos: **Node 22.18+** (roda TypeScript direto, sem build) e **FFmpeg** com `libwebp`, `libopus` e `libx264`.

```powershell
npm install
copy .env.example .env
npm start
```

O QR aparece no terminal; depois siga o [passo a passo do grupo](#montando-o-grupo-passo-a-passo).

Outros modos:

```powershell
npm start                                      # só o bot (padrão)
npm run site                                   # bot + site (QR também em http://localhost:3000/admin)
npm run site-sem-bot                           # só o site, sem WhatsApp (só downloads)
npm run converter -- video.mp4 0:05 8 saida    # converte um arquivo local
npm run check                                  # tipos + testes
```

Com Docker:

```powershell
docker build -t barulhinho .
docker run -it -v barulhinho-dados:/app/dados barulhinho
```

## Comandos do bot

| Comando | O que faz |
|---|---|
| `/som` | Figurinha com som do vídeo (10 s a partir do início) |
| `/som 0:05` | Começa em 0:05 |
| `/som 0:05-0:12` | Só esse trecho (até 30 s) |
| `/som inteiro` | Mantém o quadro todo, com bordas transparentes |
| `/fig` | Figurinha animada sem som |
| `/ajuda` | Lista os comandos |

Também aceita `!som`, `!fig` etc. O prefixo muda em `BOT_PREFIX`.

## Configuração (`.env`)

Veja [`.env.example`](.env.example). As principais:

- `ADMIN_TOKEN`: senha da página `/admin` (`/admin?token=...`). **Defina antes de expor o site na internet**;
  sem ela, `/admin` só abre em `localhost`. Quem vê o QR pode parear o número.
- `WEB_SEND_ENABLED=0` desliga o envio pelo site (fica só o download).
- `MAX_SOUND_SECONDS`: duração máxima com som (padrão 30).
- `CONCURRENCY`: conversões simultâneas (cada uma usa ~1–2 núcleos).

## Avisos

- A conexão com o WhatsApp usa o [Baileys](https://github.com/WhiskeySockets/Baileys), que **não é oficial**.
  Há risco de bloqueio do número se ele mandar muitas mensagens. Por isso há limite de pedidos por pessoa, por grupo e por IP.
- A pasta `dados/whatsapp-auth` é a chave do WhatsApp do bot. Não compartilhe e não suba para o Git (já está no `.gitignore`).
- Figurinha com som é um recurso novo do WhatsApp (nov/2026). Em aparelhos/versões sem suporte ela pode
  aparecer como mensagem não suportada ou tocar sem som.

## Créditos

Baseado no estudo de três projetos (todos MIT):

- [coelhobugado/whatsapp-figurinhas-com-som](https://github.com/coelhobugado/whatsapp-figurinhas-com-som): pipeline de conversão,
  envelope protobuf e streamingSidecar.
- [ivandneto/zapsticks-do-caos](https://github.com/ivandneto/zapsticks-do-caos): arquitetura site + Baileys num servidor só.
- [SilverFeit/StikSound](https://github.com/SilverFeit/StikSound): fluxo de recorte e limites da figurinha.

## Licença

[MIT](LICENSE).
