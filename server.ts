import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { resolveRadioRoot, scanRadioDirectory } from './src/game/radioCatalog.ts';
import type { RadioCatalog } from './src/game/radio.ts';
import { TtlLruCache } from './src/utils/networkCache.ts';
import {
  computeSha256,
  getLatestMtimeMs,
  isDistBundleStale,
} from './src/utils/serverRetryCache.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const USE_UNBUNDLED_VITE = process.env.VITE_DEV_UNBUNDLED === '1';

interface CachedRadioPayload {
  catalog: RadioCatalog;
  json: string;
  etag: string;
  dirMtimeMs: number;
  checkedAtMs: number;
}

const radioCatalogCache = new TtlLruCache<CachedRadioPayload>({
  maxEntries: 4,
  defaultTtlMs: 24 * 60 * 60_000,
});

function normalizeEtagHeader(rawTag: string): string {
  return rawTag.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

function headerMatchesEtag(headerVal: string | string[] | undefined, etag: string): boolean {
  if (!headerVal) return false;
  const target = normalizeEtagHeader(etag);
  const raw = Array.isArray(headerVal) ? headerVal.join(',') : headerVal;
  return raw
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === '*' || normalizeEtagHeader(part) === target);
}

function getCachedRadioCatalog(radioRoot: string): CachedRadioPayload {
  const key = radioRoot;
  const now = Date.now();
  const cached = radioCatalogCache.get(key);
  if (cached) {
    if (now - cached.checkedAtMs < 30_000) {
      return cached;
    }
    const currentMtimeMs = getLatestMtimeMs(radioRoot);
    if (currentMtimeMs === cached.dirMtimeMs) {
      cached.checkedAtMs = now;
      return cached;
    }
  }
  const dirMtimeMs = getLatestMtimeMs(radioRoot);
  const catalog = scanRadioDirectory(radioRoot);
  const json = JSON.stringify(catalog);
  const etag = `"${computeSha256(json).slice(0, 24)}"`;
  const payload: CachedRadioPayload = { catalog, json, etag, dirMtimeMs, checkedAtMs: now };
  radioCatalogCache.set(key, payload);
  return payload;
}

export function mountMapsStatic(app: express.Express, mapsDir: string): void {
  const staticHandler = express.static(mapsDir, {
    index: false,
    etag: true,
    lastModified: true,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-cache');
    },
  });
  app.use('/maps', staticHandler);
  app.use('/maps', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.status(404).end();
  });
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '35mb' }));

  const radioRoot = resolveRadioRoot(__dirname);
  if (fs.existsSync(radioRoot)) {
    app.use(
      '/Radio',
      express.static(radioRoot, {
        maxAge: '7d',
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
          if (/\.(mp3|wav|ogg|m4a|jpeg|jpg|png|webp)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=2592000');
          }
        },
      })
    );
  }

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/radio/stations', (req, res) => {
    const root = resolveRadioRoot(__dirname);
    const { json, etag } = getCachedRadioCatalog(root);
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    res.setHeader('ETag', etag);

    if (headerMatchesEtag(req.headers['if-none-match'], etag)) {
      res.status(304).end();
      return;
    }

    res.type('application/json').send(json);
  });

  if (!IS_PROD && USE_UNBUNDLED_VITE) {
    mountMapsStatic(app, path.join(__dirname, 'public', 'maps'));
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Serve the bundled production build in preview/dev as well so opening the AI Studio
    // preview issues ~3 HTTP requests instead of 100+ unbundled module requests (preventing 429 Rate Exceeded).
    let bundlePromise: Promise<void> | null = null;
    if (!IS_PROD && isDistBundleStale(__dirname)) {
      bundlePromise = (async () => {
        const { build } = await import('vite');
        await build({ mode: 'production', logLevel: 'warn' });
      })();
    }

    const ensureBundleReady: express.RequestHandler = async (_req, _res, next) => {
      if (bundlePromise) {
        try {
          await bundlePromise;
        } catch (err) {
          next(err);
          return;
        } finally {
          bundlePromise = null;
        }
      }
      next();
    };

    const distDir = path.resolve(__dirname, 'dist');
    const distAssetsDir = path.join(distDir, 'assets');

    // Cache Brotli/gzip-compressed buffers for JS/CSS/HTML with distinct per-encoding ETags
    // so proxies/browsers can never mix up a cached 304 across encodings or stale index.html hashes.
    const compressedAssetCache = new Map<
      string,
      { mtimeMs: number; raw: Buffer; gz: Buffer; br: Buffer | null; contentType: string; hash: string }
    >();
    const COMPRESSIBLE_MIME: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
    };
    const normalizeEtag = (rawTag: string): string =>
      rawTag.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
    const ifNoneMatchMatches = (headerVal: string | string[] | undefined, etag: string): boolean => {
      if (!headerVal) return false;
      const target = normalizeEtag(etag);
      const raw = Array.isArray(headerVal) ? headerVal.join(',') : headerVal;
      return raw
        .split(',')
        .map((part) => part.trim())
        .some((part) => part === '*' || normalizeEtag(part) === target);
    };
    const sendCompressedFile = (
      req: express.Request,
      res: express.Response,
      fullPath: string,
      cacheControl: string,
      allowConditional = true
    ): boolean => {
      const ext = path.extname(fullPath).toLowerCase();
      const contentType = COMPRESSIBLE_MIME[ext];
      if (!contentType || !fs.existsSync(fullPath)) return false;
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) return false;

      let entry = compressedAssetCache.get(fullPath);
      if (!entry || entry.mtimeMs !== stat.mtimeMs) {
        const raw = fs.readFileSync(fullPath);
        const gz = zlib.gzipSync(raw, { level: 6 });
        const br =
          typeof zlib.brotliCompressSync === 'function'
            ? zlib.brotliCompressSync(raw, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
              })
            : null;
        const hash = computeSha256(raw).slice(0, 24);
        entry = { mtimeMs: stat.mtimeMs, raw, gz, br, contentType, hash };
        compressedAssetCache.set(fullPath, entry);
      }

      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      let encoding: 'br' | 'gzip' | 'identity' = 'identity';
      let body = entry.raw;
      if (entry.br && /\bbr\b/i.test(acceptEncoding)) {
        encoding = 'br';
        body = entry.br;
      } else if (/\bgzip\b/i.test(acceptEncoding)) {
        encoding = 'gzip';
        body = entry.gz;
      }

      const etag = `"${entry.hash}-${encoding === 'gzip' ? 'gz' : encoding === 'br' ? 'br' : 'raw'}"`;
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('Cache-Control', cacheControl);
      res.setHeader('Vary', 'Accept-Encoding');
      if (allowConditional) {
        res.setHeader('ETag', etag);
        if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
          res.status(304).end();
          return true;
        }
      } else {
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      }

      if (encoding !== 'identity') {
        res.setHeader('Content-Encoding', encoding);
      }
      res.setHeader('Content-Length', String(body.byteLength));
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    };

    app.get('/api/aburra/edits-index', (_req, res) => {
      const publicEditsDir = path.join(__dirname, 'public', 'maps', 'aburra', 'edits');
      const distEditsDir = path.join(distDir, 'maps', 'aburra', 'edits');
      const editsDir = fs.existsSync(publicEditsDir)
        ? publicEditsDir
        : fs.existsSync(distEditsDir)
          ? distEditsDir
          : null;
      let files: string[] = [];
      if (editsDir) {
        try {
          files = fs
            .readdirSync(editsDir)
            .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
            .sort();
        } catch {
          files = [];
        }
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ files });
    });

    app.use('/api', (_req, res) => {
      res.status(404).json({ error: 'Ruta de API no encontrada.' });
    });
    app.use('/Radio', (_req, res) => {
      res.status(404).end();
    });

    app.use(ensureBundleReady);
    mountMapsStatic(app, path.join(distDir, 'maps'));
    app.use('/assets', (req, res, next) => {
      const rel = path.normalize(decodeURIComponent(req.path || '')).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.join(distAssetsDir, rel);
      if (
        fullPath.startsWith(distAssetsDir + path.sep) &&
        sendCompressedFile(req, res, fullPath, 'public, max-age=31536000, immutable')
      ) {
        return;
      }
      next();
    });
    app.use(
      '/assets',
      express.static(distAssetsDir, {
        maxAge: '1y',
        immutable: true,
        etag: true,
      })
    );
    app.use('/assets', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
    });
    app.get('/sw.js', (req, res) => {
      const swPath = path.join(distDir, 'sw.js');
      const fallbackSwPath = path.join(__dirname, 'public', 'sw.js');
      const resolvedSw = fs.existsSync(swPath) ? swPath : fallbackSwPath;
      if (
        !sendCompressedFile(
          req,
          res,
          resolvedSw,
          'no-cache, must-revalidate',
          true
        )
      ) {
        res.status(404).end();
      }
    });
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1d',
        etag: true,
      })
    );
    app.get('/favicon.ico', (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.status(204).end();
    });
    app.get('*', (req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (
        !sendCompressedFile(
          req,
          res,
          indexPath,
          'no-cache, must-revalidate',
          true
        )
      ) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.sendFile(indexPath);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  void startServer();
}
