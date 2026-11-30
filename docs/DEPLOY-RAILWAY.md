# Deploy no Railway

Deixa o Barulhinho rodando 24 h na nuvem, sem depender do seu PC.

**Custo:** o plano Hobby custa US$ 5/mês e já inclui US$ 5 de uso. Um bot pequeno costuma caber nisso;
o volume de 1 GB custa uns centavos (US$ 0,15/GB/mês). Confira os valores atuais em <https://railway.com/pricing>.

> Este projeto não usa `railway.json`: o Railway detecta o `Dockerfile` sozinho, e ele já liga só o bot.

## 1. Criar o serviço

1. Entre em <https://railway.com> com sua conta do GitHub e assine o plano **Hobby**.
2. **New Project › Deploy from GitHub repo** › escolha `dvarakaki/barulhinho-bot`.
   (Se o Railway pedir, autorize o acesso ao repositório.)
3. O primeiro deploy começa sozinho. Pode deixar; ele ainda vai precisar do volume e das variáveis.

## 2. Volume (onde fica a sessão do WhatsApp)

Sem volume, toda atualização apaga a sessão e você teria que escanear o QR de novo.

1. No projeto, clique com o botão direito no fundo do canvas (ou `Ctrl+K`) › **Volume** › escolha o serviço do bot.
2. **Mount path:** `/app/dados`

## 3. Variáveis

No serviço › aba **Variables**, adicione:

| Variável | Valor | Para quê |
|---|---|---|
| `ADMIN_TOKEN` | uma senha longa e aleatória | protege a página do QR (`/admin`) |
| `PORT` | `3000` | porta da página do QR |
| `CONCURRENCY` | `1` | uma conversão por vez (economiza CPU/RAM) |

Opcionais: `STICKER_PACK`, `STICKER_PUBLISHER`, `MAX_SOUND_SECONDS`, `BOT_PREFIX` (veja [`.env.example`](../.env.example)).

Gere uma senha boa no PowerShell:

```powershell
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
```

## 4. Domínio para a página do QR

Serviço › **Settings › Networking › Generate Domain** › porta **3000**.
Você recebe algo como `https://barulhinho-bot-production.up.railway.app`.

Só existem duas rotas públicas: `/health` (status) e `/admin?token=SEU_TOKEN` (QR). Todo o resto responde 404.

## 5. Trocar o bot do PC pelo do Railway

Os dois **não podem** ficar ligados ao mesmo tempo: os dois responderiam ao `/som`.

1. **Desligue o bot do PC** (no PowerShell, na pasta do projeto):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\instalar-inicializacao.ps1 -Remover
   ```
2. No Railway, confira em **Deployments › View logs** que o deploy terminou e aparece
   `[admin] página do QR na porta 3000`.
3. Abra `https://SEU-DOMINIO.up.railway.app/admin?token=SEU_TOKEN` e escaneie o QR com o celular do número do bot
   (WhatsApp › Aparelhos conectados › Conectar aparelho). A página atualiza sozinha a cada 5 s.
4. Quando aparecer **"Conectado como +55…"**, no celular, em **Aparelhos conectados**, remova o aparelho antigo
   (o do PC), que ficou parado.
5. Mande um vídeo com `/som` no grupo para testar.

## Atualizações

Todo `git push` na branch `main` faz o Railway gerar e publicar uma versão nova. Com volume, o bot fica fora do ar por
alguns segundos durante a troca (o Railway desliga a versão antiga antes de montar o volume na nova), e a sessão é mantida.

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| `/admin` responde 403 | O `token` na URL não é igual ao `ADMIN_TOKEN`. |
| `/admin` não abre | Confira se o domínio aponta para a porta 3000 e se `ADMIN_TOKEN` está definido (sem ele a página não sobe). |
| Log pede QR depois de atualizar | O volume não está montado em `/app/dados`. |
| Log: "outra cópia abriu esta mesma sessão" | Tem outra cópia do bot rodando com a mesma sessão. Desligue a outra e faça **Redeploy**. |
| O celular desconectou o bot | O bot apaga a sessão e gera QR novo sozinho: abra `/admin?token=...` e escaneie de novo. |
| Figurinhas demorando | Aumente os recursos do serviço ou deixe `CONCURRENCY=1` para não disputar CPU. |
