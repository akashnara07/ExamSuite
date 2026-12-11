import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluatePaperWithGemini,
  evaluateQuestionWithGemini,
  getHealthPayload,
  type VerifyPaperBody,
  type VerifyQuestionBody,
} from './server/aiVerification';
import {
  executeImportJobVerificationBatch,
  type ImportJobVerificationRequestBody,
} from './server/importJobWorker';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Prevent intermediate proxies from caching dynamic API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json(getHealthPayload());
  });

  app.post('/api/verify-question', async (req, res) => {
    const outcome = await evaluateQuestionWithGemini(req.body as VerifyQuestionBody | undefined);
    if (!outcome.available) {
      if (outcome.httpStatus) {
        res.status(outcome.httpStatus).json({ available: false, reason: outcome.reason });
        return;
      }
      res.json({ available: false, reason: outcome.reason });
      return;
    }
    res.json({
      available: true,
      modelName: outcome.modelName,
      result: outcome.result,
    });
  });

  app.post('/api/verify-paper', async (req, res) => {
    const outcome = await evaluatePaperWithGemini(req.body as VerifyPaperBody | undefined);
    if (!outcome.available) {
      if (outcome.httpStatus) {
        res.status(outcome.httpStatus).json({ available: false, reason: outcome.reason });
        return;
      }
      res.json({ available: false, reason: outcome.reason });
      return;
    }
    res.json({
      available: true,
      modelName: outcome.modelName,
      paperSynthesisNote: outcome.paperSynthesisNote,
    });
  });

  /**
   * Durable, idempotent batch verification routes for Excel Import Jobs.
   * Delegates to the exact same shared engine used by Vercel serverless functions in `/api/import-jobs/[jobId]/*`.
   */
  const handleImportJobBatch = async (
    req: express.Request,
    res: express.Response,
    retryFailedOnly: boolean
  ) => {
    const result = await executeImportJobVerificationBatch({
      jobId: req.params.jobId,
      authHeader: req.headers.authorization,
      requestBody: req.body as ImportJobVerificationRequestBody | undefined,
      retryFailedOnly,
    });
    res.status(result.statusCode).json(result.body);
  };

  app.post('/api/import-jobs/:jobId/start-verification', (req, res) => {
    void handleImportJobBatch(req, res, false);
  });

  app.post('/api/import-jobs/:jobId/retry-failed', (req, res) => {
    void handleImportJobBatch(req, res, true);
  });

  // Never let unknown /api/* paths fall through to the SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API route not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.all('/assets/*', (_req, res) => {
      res.status(404).json({ ok: false, error: 'Static asset not found.' });
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SRMCOP ExamSuite server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SRMCOP ExamSuite server:', err);
  process.exit(1);
});
