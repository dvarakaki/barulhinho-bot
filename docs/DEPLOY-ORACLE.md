# Deploy grátis na Oracle Cloud (Always Free)

Deixa o Barulhinho rodando 24 h numa máquina grátis da Oracle, sem depender do seu PC.
Leva uns 20 minutos. Os nomes dos menus da Oracle podem mudar um pouco com o tempo.

> O bot só faz conexões de saída (para o WhatsApp). **Não precisa abrir porta nenhuma** no firewall.

## 1. Criar a conta

1. Acesse <https://www.oracle.com/cloud/free/> › **Start for free**.
2. **Home Region:** escolha **Brazil East (São Paulo)** (ou Vinhedo). ⚠️ Ela não pode ser trocada depois,
   e as máquinas grátis só podem ser criadas nela.
3. O cadastro pede cartão de crédito só para verificar a identidade. Os recursos **Always Free** não são cobrados.

## 2. Criar a máquina (VM)

No painel: **☰ › Compute › Instances › Create instance**.

| Campo | O que escolher |
|---|---|
| **Name** | `barulhinho` |
| **Image** | **Change image** › **Ubuntu** › *Canonical Ubuntu 24.04* |
| **Shape** | **Change shape** › **Ampere** › `VM.Standard.A1.Flex` com **2 OCPUs** e **12 GB** de memória (cabe no grátis: até 4 OCPUs e 24 GB no total) |
| **Networking** | deixe o padrão (cria a rede) e mantenha **Assign a public IPv4 address** marcado |
| **Add SSH keys** | **Generate a key pair for me** › **Save private key** (guarde o arquivo `.key`, é sua única chave de acesso) |

Clique em **Create**. Em 1–2 minutos o status fica **Running**; anote o **Public IP address**.

**Deu "Out of capacity"?** As máquinas ARM grátis às vezes esgotam. Tente outro *Availability domain* na mesma tela,
tente de novo mais tarde, ou use o shape **`VM.Standard.E2.1.Micro`** (AMD, também grátis). Ela é fraca (1 GB de RAM),
então as figurinhas demoram mais, mas funciona: o script de instalação cria um swap automaticamente.

## 3. Entrar na máquina

No PowerShell do seu PC (troque o caminho da chave e o IP):

```powershell
ssh -i C:\Users\SEU_USUARIO\Downloads\ssh-key.key ubuntu@IP_DA_MAQUINA
```

Na primeira vez, responda `yes`. Se aparecer **"UNPROTECTED PRIVATE KEY FILE"**, corrija a permissão da chave e tente de novo:

```powershell
icacls C:\Users\SEU_USUARIO\Downloads\ssh-key.key /inheritance:r /grant:r "$($env:USERNAME):R"
```

## 4. Instalar o bot

Já conectado na máquina (o prompt fica tipo `ubuntu@barulhinho:~$`), cole:

```bash
curl -fsSL https://raw.githubusercontent.com/dvarakaki/barulhinho-bot/main/scripts/instalar-servidor.sh | sudo bash
```

O script instala Node.js e FFmpeg, baixa o projeto e deixa o bot rodando como serviço:
ele liga sozinho quando a máquina reinicia e religa se cair.

## 5. Trocar o bot do PC pelo da Oracle

Os dois **não podem** ficar ligados ao mesmo tempo: os dois responderiam ao `/som`.

1. **Desligue o bot do PC** (PowerShell, na pasta do projeto):
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\instalar-inicializacao.ps1 -Remover
   ```
2. Na máquina da Oracle, mostre o QR:
   ```bash
   sudo journalctl -u barulhinho -f -o cat
   ```
   Se o QR aparecer cortado, maximize a janela do terminal ou diminua a fonte (`Ctrl` + `-`).
3. Escaneie com o celular do número do bot (WhatsApp › Aparelhos conectados › Conectar aparelho).
   Quando aparecer `[whatsapp] conectado como +55…`, aperte `Ctrl+C` (o bot continua rodando).
4. No celular, em **Aparelhos conectados**, remova o aparelho antigo (o do PC).
5. Mande um vídeo com `/som` no grupo para testar.

Pode fechar o terminal e desligar o PC: o bot continua na Oracle.

### Alternativa: levar a sessão do PC (sem escanear QR de novo)

Com o bot do PC já desligado (passo 5.1), no PowerShell do PC, na pasta do projeto:

```powershell
scp -i C:\Users\SEU_USUARIO\Downloads\ssh-key.key -r dados\whatsapp-auth ubuntu@IP_DA_MAQUINA:/tmp/
```

E na máquina da Oracle:

```bash
sudo systemctl stop barulhinho
sudo rm -rf /var/lib/barulhinho/dados/whatsapp-auth
sudo mv /tmp/whatsapp-auth /var/lib/barulhinho/dados/
sudo chown -R barulhinho:barulhinho /var/lib/barulhinho/dados
sudo systemctl start barulhinho
sudo journalctl -u barulhinho -n 20 -o cat
```

Depois apague a pasta `dados\whatsapp-auth` do PC: ela é a chave do WhatsApp do bot e não deve ficar em dois lugares.

## 6. Evitar que a Oracle recupere a máquina

A Oracle pode recuperar máquinas **Always Free** que ficam muito tempo paradas (pouco uso de CPU, rede e memória),
e um bot costuma passar a maior parte do tempo parado. Para evitar:

- **Recomendado:** **☰ › Billing › Upgrade and manage payment** › mude a conta para **Pay As You Go**.
  Os recursos Always Free continuam grátis; você só pagaria se criasse algo fora do grátis.
  Para ficar tranquilo, crie um alerta de gastos em **☰ › Billing › Budgets** (ex.: US$ 1).
- Se preferir não fazer upgrade, fique de olho nos e-mails da Oracle avisando sobre máquina ociosa.

## Dia a dia

| Para… | Comando (na máquina da Oracle) |
|---|---|
| Ver se está rodando | `sudo systemctl status barulhinho` |
| Ver o log ao vivo | `sudo journalctl -u barulhinho -f -o cat` |
| Reiniciar | `sudo systemctl restart barulhinho` |
| Atualizar para a última versão do GitHub | rode de novo o comando do passo 4 |
| Mudar configuração | `sudo nano /etc/barulhinho.env` e depois reinicie |

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| `ssh: connect ... timed out` | Confira o IP público e se a máquina está **Running**. |
| `Permission denied (publickey)` | Use a chave `.key` baixada na criação e o usuário `ubuntu`. |
| Log: "outra cópia abriu esta mesma sessão" | O bot do PC ainda está ligado. Desligue (passo 5.1) e rode `sudo systemctl restart barulhinho`. |
| O celular desconectou o bot | O bot gera um QR novo sozinho: veja com `sudo journalctl -u barulhinho -f -o cat` e escaneie. |
| Figurinhas muito lentas | Na E2.1.Micro é normal; se der, use a Ampere A1. Mantenha `CONCURRENCY=1` em máquinas fracas. |
