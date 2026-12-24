import { useEffect, useState } from 'react';
import { Download, Moon, Sun } from 'lucide-react';
import { CodeExplorer } from './components/CodeExplorer';
import {
  CenariosView,
  FocusView,
  HistoricoView,
  IndicadoresView,
  MetodologiaView,
  OverviewView,
} from './components/Views';

type PageId = 'overview' | 'indicadores' | 'focus' | 'cenarios' | 'historico' | 'metodologia' | 'codigo';

const NAV_ITEMS: Array<{ id: PageId; label: string }> = [
  { id: 'overview', label: 'Executivo' },
  { id: 'indicadores', label: 'Indicadores' },
  { id: 'focus', label: 'Focus' },
  { id: 'cenarios', label: 'Cenários' },
  { id: 'historico', label: 'Previsto×Real' },
  { id: 'codigo', label: 'Código' },
];

export default function App() {
  const [page, setPage] = useState<PageId>('overview');
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = localStorage.getItem('brmm_preview_theme');
    return saved === 'dark';
  });
  const [liveStatus, setLiveStatus] = useState<{
    checked: boolean;
    live: boolean;
    selic?: number | null;
    ipca?: number | null;
  }>({ checked: false, live: false });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem('brmm_preview_theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  useEffect(() => {
    fetch('/api/live-bcb')
      .then((r) => r.json())
      .then((data) => {
        if (data.live && data.series) {
          const lastVal = (arr?: Array<{ valor: string }>) => {
            if (!arr || !arr.length) return null;
            const n = Number(arr[arr.length - 1].valor);
            return Number.isFinite(n) ? n : null;
          };
          setLiveStatus({
            checked: true,
            live: true,
            selic: lastVal(data.series.selic_meta),
            ipca: lastVal(data.series.ipca_12m),
          });
        } else {
          setLiveStatus({ checked: true, live: false });
        }
      })
      .catch(() => setLiveStatus({ checked: true, live: false }));
  }, []);

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-[#111827] dark:bg-[#0B1120] dark:text-[#F1F5F9]">
      {/* Strict 3-zone top bar contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
        <div className="mx-auto flex h-15 max-w-[1280px] items-center justify-between gap-8 px-5">
          <button
            type="button"
            onClick={() => setPage('overview')}
            className="shrink-0 whitespace-nowrap font-serif text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            br-macro-monitor
          </button>

          <nav className="hidden items-center gap-6 overflow-x-auto md:flex" aria-label="Navegação principal">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(item.id)}
                className={`shrink-0 whitespace-nowrap border-b-2 py-1 text-sm font-medium transition-colors ${
                  page === item.id
                    ? 'border-[#1E3A8A] text-slate-900 dark:border-blue-400 dark:text-slate-100'
                    : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <a
            href="/api/project/download"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#1E3A8A] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[#172D6B] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            <Download className="h-3.5 w-3.5" />
            Baixar ZIP
          </a>
        </div>
      </header>

      {/* Sub-bar inside workspace with mobile nav, methodology link, data source note, and theme switch */}
      <div className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {liveStatus.checked
                ? liveStatus.live
                  ? 'Selic e IPCA atualizados ao vivo via BCB SGS'
                  : 'Preview visual com série ilustrativa (código Python real disponível na aba Código)'
                : 'Consultando API pública do BCB SGS…'}
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setPage('metodologia')}
              className="underline-offset-2 hover:text-slate-900 hover:underline dark:hover:text-slate-100"
            >
              Metodologia
            </button>
          </div>

          <div className="flex items-center gap-3">
            <select
              value={page}
              onChange={(e) => setPage(e.target.value as PageId)}
              aria-label="Navegar página"
              className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-800 md:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {NAV_ITEMS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
              <option value="metodologia">Metodologia</option>
            </select>
            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {isDark ? 'Claro' : 'Escuro'}
            </button>
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-[1280px] px-5 py-7">
        {page === 'overview' && (
          <OverviewView isDark={isDark} liveSelic={liveStatus.selic} liveIpca={liveStatus.ipca} />
        )}
        {page === 'indicadores' && <IndicadoresView isDark={isDark} />}
        {page === 'focus' && <FocusView isDark={isDark} />}
        {page === 'cenarios' && <CenariosView isDark={isDark} />}
        {page === 'historico' && <HistoricoView isDark={isDark} />}
        {page === 'metodologia' && <MetodologiaView />}
        {page === 'codigo' && <CodeExplorer />}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-5">
          <span>br-macro-monitor · Python 3.13 + uv · SQLite · GitHub Actions</span>
          <span>Conteúdo estritamente educacional e informativo (não constitui recomendação de investimento).</span>
        </div>
      </footer>
    </div>
  );
}
