import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import { initializeSchema } from './db.ts';
import { ensureBaseRolesAndCatalog } from './seed.ts';
import { apiRouter } from './routes.ts';
import { securityHeaders } from './middleware/security.ts';

export async function createApp(options?: { enableVite?: boolean }): Promise<Express> {
  initializeSchema();
  ensureBaseRolesAndCatalog();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', apiRouter);

  // Return clean JSON errors for unknown /api/* routes or malformed JSON payloads
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: Error & { type?: string; status?: number }, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      if (err.type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      console.error('Unhandled API error:', err);
      res.status(err.status || 500).json({ error: 'Internal server error.' });
      return;
    }
    next(err);
  });

  const enableVite = options?.enableVite ?? true;
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isProd = process.env.NODE_ENV === 'production' && hasDist;

  if (enableVite && !isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // Serve Vite client utilities (updateStyle, removeStyle, createHotContext) without opening a failing HMR WebSocket
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result?.code) {
          const patched = result.code.replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '// HMR WebSocket disabled in preview environment'
          );
          res.type('application/javascript').send(patched);
          return;
        }
      } catch (err) {
        next(err);
        return;
      }
      next();
    });

    app.use(vite.middlewares);
  } else if (hasDist) {
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}
