/**
 * Uma única conexão com o WhatsApp (Baileys), compartilhada pelo bot e pelo site.
 * O número conectado funciona como um "aparelho conectado" (igual ao WhatsApp Web).
 */
import { mkdir, rm } from 'node:fs/promises';
import makeWASocket, {
  DisconnectReason, fetchLatestWaWebVersion, useMultiFileAuthState, type WAMessage, type WASocket, type WAVersion,
} from 'baileys';
import pino from 'pino';
import qrcodeTerminal from 'qrcode-terminal';

export type ConnectionStatus = 'desligado' | 'conectando' | 'aguardando-qr' | 'conectado';

type MessageHandler = (message: WAMessage, socket: WASocket) => Promise<void>;

export class WhatsAppConnection {
  status: ConnectionStatus = 'desligado';
  /** Último QR recebido (texto bruto), enquanto espera escanear. */
  qr: string | undefined;
  socket: WASocket | undefined;

  private readonly authDir: string;
  private readonly handlers: MessageHandler[] = [];
  private readonly logger = pino({ level: process.env.LOG_LEVEL || 'silent' });
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private stopping = false;

  constructor(authDir: string) {
    this.authDir = authDir;
  }

  /** Número conectado (só dígitos), quando conectado. */
  get number(): string | undefined {
    return this.socket?.user?.id?.split(':')[0]?.split('@')[0];
  }

  onMessage(handler: MessageHandler): void {
    this.handlers.push(handler);
  }

  /**
   * Versão atual do WhatsApp Web. A que vem embutida no Baileys fica velha e o
   * WhatsApp passa a recusar a conexão (código 405). Se a busca falhar, usa a embutida.
   */
  private async waWebVersion(): Promise<WAVersion | undefined> {
    try {
      const { version, error } = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
      if (!error) return version;
    } catch { /* usa a embutida */ }
    console.warn('[whatsapp] não consegui buscar a versão atual do WhatsApp Web; usando a embutida');
    return undefined;
  }

  /**
   * Depois de um tempo desligado, o WhatsApp guarda as mensagens pendentes e entrega em lotes.
   * O Baileys pede só o primeiro lote (100) e segura todas as mensagens novas até a fila acabar,
   * então com mais de 100 pendentes o bot ficava surdo. Aqui pedimos lotes até a fila esvaziar.
   */
  private drainOfflineQueue(socket: WASocket): void {
    let timer: NodeJS.Timeout | undefined;
    const stop = () => { clearInterval(timer); timer = undefined; };
    socket.ws.on('CB:ib,,offline_preview', () => {
      if (timer) return;
      const startedAt = Date.now();
      timer = setInterval(() => {
        if (Date.now() - startedAt > 15 * 60_000) { stop(); return; }
        socket.sendNode({ tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: '100' } }] })
          .catch(() => { /* a conexão caiu; o close para o timer */ });
      }, 2000);
    });
    socket.ev.on('connection.update', ({ connection, receivedPendingNotifications }) => {
      if (receivedPendingNotifications) {
        if (timer) console.log('[whatsapp] mensagens pendentes recebidas');
        stop();
      }
      if (connection === 'close') stop();
    });
  }

  async start(): Promise<void> {
    this.stopping = false;
    await mkdir(this.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    this.status = 'conectando';
    const version = await this.waWebVersion();
    const socket = makeWASocket({ auth: state, version, logger: this.logger, markOnlineOnConnect: false, syncFullHistory: false });
    this.socket = socket;

    socket.ev.on('creds.update', () => { saveCreds().catch(error => console.error('[whatsapp] não salvei a sessão:', error)); });
    this.drainOfflineQueue(socket);

    socket.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        this.qr = qr;
        this.status = 'aguardando-qr';
        console.log('\n[whatsapp] Escaneie o QR (WhatsApp › Aparelhos conectados › Conectar aparelho):\n');
        qrcodeTerminal.generate(qr, { small: true });
      }
      if (connection === 'open') {
        this.qr = undefined;
        this.status = 'conectado';
        this.reconnectAttempt = 0;
        console.log(`[whatsapp] conectado como +${this.number}`);
        console.log('[bot] pronto! Adicione este número a um grupo e mande um vídeo com a legenda /som.');
      }
      if (connection === 'close' && !this.stopping && this.socket === socket) {
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        this.status = 'conectando';
        if (code === DisconnectReason.loggedOut) {
          // O celular removeu o aparelho: apaga a sessão e gera um QR novo.
          console.warn('[whatsapp] sessão encerrada pelo celular; gerando um QR novo.');
          void rm(this.authDir, { recursive: true, force: true }).then(() => this.start());
          return;
        }
        if (code === DisconnectReason.connectionReplaced) {
          console.error('[whatsapp] outra cópia abriu esta mesma sessão. Feche a outra e reinicie.');
          this.status = 'desligado';
          return;
        }
        const delay = code === DisconnectReason.restartRequired ? 500 : Math.min(60_000, 1000 * 2 ** Math.min(this.reconnectAttempt++, 6));
        if (code !== DisconnectReason.restartRequired) console.warn(`[whatsapp] conexão caiu (${code ?? '?'}); tentando de novo em ${delay / 1000}s`);
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => { this.start().catch(error => console.error('[whatsapp] falha ao reconectar:', error)); }, delay);
      }
    });

    socket.ev.on('messages.upsert', ({ messages, type }) => {
      // 'append' inclui mensagens que o próprio número mandou pelo celular (quando o bot roda no seu número).
      // Repetições são descartadas pelo handler (id já visto) e mensagens velhas pela idade.
      if (type !== 'notify' && type !== 'append') return;
      for (const message of messages)
        for (const handler of this.handlers)
          handler(message, socket).catch(error => console.error('[bot] erro ao tratar mensagem:', error));
    });
  }

  /** Socket pronto para enviar, ou erro explicando por quê. */
  ready(): WASocket {
    if (this.status !== 'conectado' || !this.socket) throw new Error('O WhatsApp do bot não está conectado.');
    return this.socket;
  }

  /** Converte um telefone digitado (+55 11 9...) no JID do WhatsApp, conferindo se o número existe. */
  async resolvePhone(phone: string): Promise<string | undefined> {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) return undefined;
    const [result] = (await this.ready().onWhatsApp(digits)) ?? [];
    return result?.exists ? result.jid : undefined;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.socket?.end(undefined);
    this.status = 'desligado';
  }
}
