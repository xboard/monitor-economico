import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderOpen, Search } from 'lucide-react';

interface RepoFile {
  path: string;
  size: number;
  category: string;
}

export function CodeExplorer() {
  const [files, setFiles] = useState<RepoFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('README.md');
  const [content, setContent] = useState<string>('');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingFile, setLoadingFile] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('Todos');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/project/files')
      .then((r) => r.json())
      .then((data) => {
        const list: RepoFile[] = data.files || [];
        setFiles(list);
        if (list.length > 0 && !list.some((f) => f.path === 'README.md')) {
          setSelectedPath(list[0].path);
        }
      })
      .catch(() => setFiles([]))
      .finally(() => setLoadingList(false));
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    setLoadingFile(true);
    fetch(`/api/project/file?path=${encodeURIComponent(selectedPath)}`)
      .then((r) => r.json())
      .then((data) => setContent(data.content || ''))
      .catch(() => setContent('Não foi possível carregar este arquivo.'))
      .finally(() => setLoadingFile(false));
  }, [selectedPath]);

  const categories = useMemo(
    () => ['Todos', ...Array.from(new Set(files.map((f) => f.category)))],
    [files],
  );

  const visibleFiles = useMemo(() => {
    return files.filter((f) => {
      const matchCat = category === 'Todos' || f.category === category;
      const matchQ = !query.trim() || f.path.toLowerCase().includes(query.trim().toLowerCase());
      return matchCat && matchQ;
    });
  }, [files, category, query]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Repositório Python 3.13 + uv · SQLite · GitHub Actions · GitHub Pages
          </p>
          <h1 className="mt-1 font-serif text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
            Código-Fonte Completo & Download
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {files.length} arquivos gerados em disco, prontos para executar com <code className="font-mono text-xs">uv sync</code> e <code className="font-mono text-xs">uv run macro-monitor run-all</code>.
          </p>
        </div>
        <a
          href="/api/project/download"
          className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-md bg-[#1E3A8A] px-4 text-sm font-medium text-white transition-colors hover:bg-[#172D6B] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
        >
          <Download className="h-4 w-4" />
          Baixar br-macro-monitor.zip
        </a>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <aside className="rounded-md border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
          <div className="space-y-2.5 pb-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filtrar arquivo…"
                className="h-8 w-full rounded-md border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs text-slate-900 focus:border-[#1E3A8A] focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    category === cat
                      ? 'bg-[#1E3A8A] text-white dark:bg-blue-500 dark:text-slate-950'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="thin-scroll max-h-[560px] space-y-0.5 overflow-y-auto border-t border-slate-100 pt-2 dark:border-slate-800">
            {loadingList ? (
              <p className="px-2 py-4 text-xs text-slate-500">Carregando árvore de arquivos…</p>
            ) : visibleFiles.length === 0 ? (
              <p className="px-2 py-4 text-xs text-slate-500">Nenhum arquivo corresponde ao filtro.</p>
            ) : (
              visibleFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelectedPath(f.path)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                    selectedPath === f.path
                      ? 'bg-slate-100 font-medium text-[#1E3A8A] dark:bg-slate-800 dark:text-blue-400'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    <span className="truncate font-mono">{f.path}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                    {(f.size / 1024).toFixed(1)} KB
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>

        <div className="flex flex-col rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
            <span className="flex min-w-0 items-center gap-2 font-mono text-xs text-slate-700 dark:text-slate-300">
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate">br-macro-monitor/{selectedPath}</span>
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
          <div className="thin-scroll max-h-[600px] overflow-auto bg-slate-50 p-4 dark:bg-slate-950">
            {loadingFile ? (
              <p className="font-mono text-xs text-slate-500">Carregando conteúdo…</p>
            ) : (
              <pre className="font-mono text-[12px] leading-relaxed text-slate-800 dark:text-slate-200">
                <code>{content}</code>
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
