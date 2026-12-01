import { createServer } from 'node:http';
import { resolve } from 'node:path';
import express from 'express';
import { createApp } from './app.js';

const workspace = await createApp({ path: process.env.DATABASE_PATH || './data/bench.sqlite' });
const server = createServer(workspace.app);
const port = Number(process.env.PORT ?? 3173);
let stopVite: (() => Promise<void>) | undefined;

if (process.argv.includes('--dev')) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({ server: { middlewareMode: true, hmr: { server } } });
  workspace.app.use(vite.middlewares);
  stopVite = () => vite.close();
} else {
  const web = resolve('dist/web');
  workspace.app.use(express.static(web));
  workspace.app.get('/{*path}', (_request, response) => response.sendFile(resolve(web, 'index.html')));
}

server.listen(port, '127.0.0.1', () => console.log(`Prompt Bench is running at http://127.0.0.1:${port}`));
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  const closed = new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
  await Promise.all([closed, stopVite?.()]);
  await workspace.close();
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { void stop().catch(() => { process.exitCode = 1; }); });
}
