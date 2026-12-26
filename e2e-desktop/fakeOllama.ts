import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ChatBody {
  model: string;
  options: { num_ctx: number };
  format?: object;
  messages: { role: string; content: string }[];
}

export interface FakeOllama {
  url: string;
  chats: ChatBody[];
  /** Methods and paths of every request received, preflights included. */
  requests: string[];
  close(): Promise<void>;
}

/**
 * A real HTTP server that answers like Ollama. Like a local server that does
 * not know this app, it sends no CORS headers and rejects preflight requests:
 * only the desktop shell can make it reachable.
 */
export async function startFakeOllama(answer: string): Promise<FakeOllama> {
  const chats: ChatBody[] = [];
  const requests: string[] = [];
  const json = (response: ServerResponse, value: unknown): void => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  };
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.method === 'GET' && request.url === '/api/version') return json(response, { version: '0.12.6' });
      if (request.method === 'GET' && request.url === '/api/tags') {
        return json(response, { models: [{ name: 'qwen3:8b', size: 5_200_000_000, details: { parameter_size: '8.2B' } }] });
      }
      if (request.method === 'POST' && request.url === '/api/chat') {
        chats.push(JSON.parse(Buffer.concat(chunks).toString()) as ChatBody);
        response.setHeader('Content-Type', 'application/x-ndjson');
        for (const content of answer.match(/[\s\S]{1,2000}/g) ?? []) {
          response.write(`${JSON.stringify({ model: 'qwen3:8b', message: { content } })}\n`);
        }
        response.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 900, eval_count: 700 })}\n`);
        return;
      }
      response.statusCode = 403;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    chats,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
