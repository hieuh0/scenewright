import type { FastifyInstance } from 'fastify';

/** Hostnames that name this machine's loopback interface. */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * True when a `Host` header names this server on the loopback interface.
 *
 * DNS rebinding makes a web page's own hostname resolve to 127.0.0.1, so the
 * browser treats calls to this server as same-origin and CORS stops nothing.
 * Such requests still carry the attacker's hostname in `Host`, which is what
 * this check refuses. When `port` is given the header must name that port
 * too; without a port (in-process use, such as tests) only the hostname is
 * checked.
 */
export function isLoopbackHost(host: string | undefined, port?: number): boolean {
  if (!host) return false;
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/i.exec(host.trim());
  if (!match) return false;
  const hostname = (match[1] ?? '').toLowerCase();
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return false;
  if (port === undefined) return true;
  const given = match[2] === undefined ? 80 : Number(match[2]);
  return given === port;
}

/** Refuse (421) every request, WebSocket upgrades included, whose Host is not this server on loopback. */
export function registerHostGuard(app: FastifyInstance, port?: number): void {
  app.addHook('onRequest', (request, reply, done) => {
    if (isLoopbackHost(request.headers.host, port)) {
      done();
      return;
    }
    request.log.warn({ host: request.headers.host }, 'refused a request for a foreign Host');
    // A refused WebSocket upgrade owns its raw socket (the HTTP server let go
    // of it): close it once the answer is written, or it stays open.
    if (request.headers.upgrade) reply.raw.once('finish', () => request.raw.socket.destroy());
    void reply.code(421).header('connection', 'close').send({ error: 'Misdirected request: this server only answers to 127.0.0.1 or localhost' });
  });
}
