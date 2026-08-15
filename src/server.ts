#!/usr/bin/env node
/**
 * Local HTTP entry point.
 *
 * Like `cli.ts`, its only job is to build the real world — a socket, a port,
 * the container — and hand it to a controller. All behaviour lives behind that
 * seam, which is why the HTTP adapter's tests need no server at all.
 *
 * This is a development tool: it binds to localhost and has no auth.
 */

import { createServer, type IncomingMessage } from 'node:http';
import { HttpController } from './adapters/http/http-controller';
import { createContainer } from './infrastructure/di/container';

/**
 * Not 3000: that port is contested on most development machines, and a
 * neighbour already holding it on IPv6 while we bind IPv4 produces the worst
 * kind of confusion — the server starts cleanly and the browser still reaches
 * somebody else.
 */
const DEFAULT_PORT = 4010;
/** Localhost only. This is a development tool with no authentication. */
const HOST = '127.0.0.1';
/** Generous for EDI, small enough that a stray upload cannot exhaust memory. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error(`Request body exceeds ${MAX_BODY_BYTES} bytes.`));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const container = createContainer({
  ...(process.env.EDI_MAPPINGS_DIR ? { mappingsDirectory: process.env.EDI_MAPPINGS_DIR } : {}),
  ...(process.env.EDI_CODELISTS_DIR
    ? { codeListsDirectory: process.env.EDI_CODELISTS_DIR }
    : {}),
});
const controller = new HttpController(container);

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? HOST}`);
    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    try {
      const body = request.method === 'POST' ? await readBody(request) : '';
      const result = await controller.handle({
        method: request.method ?? 'GET',
        path: url.pathname,
        query,
        body,
      });
      response.writeHead(result.status, result.headers);
      response.end(result.body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: message }));
    }
  })();
});

const port = Number(process.env.PORT ?? DEFAULT_PORT);

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    process.stderr.write(
      `Port ${port} is already in use. Try: PORT=${port + 1} npm run dev\n`,
    );
    process.exitCode = 1;
    return;
  }
  throw error;
});

server.listen(port, HOST, () => {
  // The explicit IPv4 address is printed alongside the friendly name: if some
  // other process holds this port on IPv6, `localhost` may resolve there first.
  process.stdout.write(
    `EDI Engine playground: http://localhost:${port}  (http://${HOST}:${port})\n`,
  );
});
