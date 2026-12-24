import fs from 'fs';
import path from 'path';
import express, { type Request, type Response } from 'express';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';

const PORT = 3000;
const PROJECT_ROOT = path.resolve(process.cwd(), 'br-macro-monitor');

interface FileEntry {
  path: string;
  size: number;
  category: string;
}

function collectFiles(dir: string, base: string = dir): FileEntry[] {
  if (!fs.existsSync(dir)) return [];
  const results: FileEntry[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === '.venv' || entry.name === 'node_modules') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, base));
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).replace(/\\/g, '/');
      const stat = fs.statSync(full);
      let category = 'Configuração';
      if (rel.startsWith('src/')) category = 'Pipeline Python';
      else if (rel.startsWith('templates/')) category = 'Templates Jinja2';
      else if (rel.startsWith('static/')) category = 'Frontend Estático';
      else if (rel.startsWith('tests/')) category = 'Testes (pytest)';
      else if (rel.startsWith('.github/')) category = 'GitHub Actions';
      else if (rel === 'README.md') category = 'Documentação';
      results.push({ path: rel, size: stat.size, category });
    }
  }
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function safeResolveProjectFile(relPath: string): string | null {
  if (!relPath || relPath.includes('\0')) return null;
  const resolved = path.resolve(PROJECT_ROOT, relPath);
  const rel = path.relative(PROJECT_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 6000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'br-macro-monitor/1.0' },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/project/files', (_req: Request, res: Response) => {
    const files = collectFiles(PROJECT_ROOT);
    res.json({ root: 'br-macro-monitor', totalFiles: files.length, files });
  });

  app.get('/api/project/file', (req: Request, res: Response) => {
    const relPath = String(req.query.path ?? '');
    const full = safeResolveProjectFile(relPath);
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.status(404).json({ error: 'Arquivo não encontrado.' });
      return;
    }
    const content = fs.readFileSync(full, 'utf-8');
    res.json({ path: relPath, content, size: Buffer.byteLength(content, 'utf-8') });
  });

  app.get('/api/project/download', async (_req: Request, res: Response) => {
    try {
      const zip = new JSZip();
      const folder = zip.folder('br-macro-monitor');
      const files = collectFiles(PROJECT_ROOT);
      for (const f of files) {
        const full = safeResolveProjectFile(f.path);
        if (full && fs.existsSync(full) && folder) {
          folder.file(f.path, fs.readFileSync(full));
        }
      }
      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="br-macro-monitor.zip"');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao gerar ZIP.' });
    }
  });

  // Consulta opcional ao vivo de séries públicas do BCB SGS (com fallback gracioso)
  app.get('/api/live-bcb', async (_req: Request, res: Response) => {
    const seriesMap: Array<{ key: string; code: number; n: number }> = [
      { key: 'selic_meta', code: 432, n: 12 },
      { key: 'ipca_12m', code: 13522, n: 12 },
      { key: 'ptax_venda', code: 1, n: 12 },
      { key: 'ibcbr_sa', code: 24364, n: 12 },
      { key: 'dbgg_pib', code: 13762, n: 12 },
    ];
    try {
      const entries = await Promise.all(
        seriesMap.map(async ({ key, code, n }) => {
          const url = `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados/ultimos/${n}?formato=json`;
          const data = (await fetchJsonWithTimeout(url, 5000)) as Array<{ data: string; valor: string }>;
          return [key, data] as const;
        }),
      );
      const payload = Object.fromEntries(entries);
      res.json({ live: true, fetchedAt: new Date().toISOString(), series: payload });
    } catch (err) {
      res.json({
        live: false,
        reason: err instanceof Error ? err.message : 'API externa inacessível neste ambiente.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`br-macro-monitor server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
