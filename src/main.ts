/**
 * Sobe tudo num processo só, compartilhando a mesma conexão do WhatsApp:
 *   - o site (upload de vídeo → figurinha com som, download e envio para um número);
 *   - o bot (/som no grupo ou no privado).
 *
 *   node src/main.ts              site + bot        (npm run site)
 *   node src/main.ts --sem-site   só o bot          (npm start)
 *   node src/main.ts --sem-bot    só o site, sem WhatsApp
 *
 * Só o bot + ADMIN_TOKEN definido: sobe uma página mínima (/admin com o QR e /health), útil num
 * servidor como o Railway, onde não dá para ver o QR no terminal.
 */
import { config } from './config.ts';
import { checkTools } from './core/ffmpeg.ts';
import { WorkQueue } from './core/queue.ts';
import { createBotHandler } from './bot/handler.ts';
import { createWebServer } from './web/server.ts';
import { WhatsAppConnection } from './whatsapp/connection.ts';

const args = new Set(process.argv.slice(2));
const withBot = !args.has('--sem-bot');
const withSite = !args.has('--sem-site');

const problems = await checkTools();
if (problems.length) {
  console.error('Problemas com o FFmpeg:\n - ' + problems.join('\n - '));
  process.exit(1);
}

const queue = new WorkQueue(config.concurrency);
let whatsapp: WhatsAppConnection | undefined;

if (withBot) {
  whatsapp = new WhatsAppConnection(config.authDir);
  whatsapp.onMessage(createBotHandler(queue));
  await whatsapp.start();
}

if (withSite) {
  createWebServer(whatsapp, queue).listen(config.port, () => {
    console.log(`[site] http://localhost:${config.port}`);
    if (whatsapp) console.log(`[site] conexão do bot: http://localhost:${config.port}/admin${config.adminToken ? '?token=…' : ''}`);
  });
} else if (whatsapp && config.adminToken) {
  createWebServer(whatsapp, queue, { publicSite: false }).listen(config.port, () => {
    console.log(`[admin] página do QR na porta ${config.port}: /admin?token=…`);
  });
}

const shutdown = async () => {
  await whatsapp?.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
