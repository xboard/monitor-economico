/* Utilidades compartilhadas: tema, fetch JSON, formatadores pt-BR, ECharts, tabelas e CSV. */
window.BRMM = (function () {
  const chartRegistry = [];

  function initTheme() {
    const btn = document.getElementById('theme-toggle');
    const applyLabel = () => {
      if (!btn) return;
      btn.textContent = document.documentElement.classList.contains('dark') ? 'Claro' : 'Escuro';
    };
    applyLabel();
    if (btn) {
      btn.addEventListener('click', () => {
        document.documentElement.classList.toggle('dark');
        const isDark = document.documentElement.classList.contains('dark');
        localStorage.setItem('brmm_theme', isDark ? 'dark' : 'light');
        applyLabel();
        document.dispatchEvent(new CustomEvent('brmm:themechange', { detail: { isDark } }));
      });
    }
  }

  function themePalette() {
    const dark = document.documentElement.classList.contains('dark');
    return {
      dark,
      text: dark ? '#e2e8f0' : '#1f2937',
      muted: dark ? '#94a3b8' : '#64748b',
      grid: dark ? '#25324d' : '#e5e7eb',
      primary: dark ? '#60a5fa' : '#1e3a8a',
      ok: dark ? '#4ade80' : '#15803d',
      warn: dark ? '#fbbf24' : '#b45309',
      err: dark ? '#f87171' : '#b91c1c',
      neutral: dark ? '#cbd5e1' : '#475569',
    };
  }

  function modelPalette() {
    const dark = document.documentElement.classList.contains('dark');
    return {
      realized: dark ? '#34d399' : '#15803d',
      regra: dark ? '#60a5fa' : '#1d4ed8',
      regraPess: dark ? '#f87171' : '#dc2626',
      regraOpt: dark ? '#2dd4bf' : '#0d9488',
      ml: dark ? '#fbbf24' : '#d97706',
      bvar: dark ? '#a78bfa' : '#7c3aed',
      focus: dark ? '#94a3b8' : '#64748b',
    };
  }

  function hexToRgba(hex, alpha) {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  async function fetchJson(path) {
    const resp = await fetch(path, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ao carregar ${path}`);
    return resp.json();
  }

  function fmtNum(v, decimals = 2) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
    return Number(v).toLocaleString('pt-BR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtPct(v, decimals = 2) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
    return `${fmtNum(v, decimals)}%`;
  }

  function createChart(elOrId) {
    const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
    if (!el) return null;
    if (typeof window.echarts === 'undefined') {
      el.innerHTML = '<div class="chart-error">Biblioteca ECharts indisponível (verifique conexão com CDN).</div>';
      return null;
    }
    const existing = window.echarts.getInstanceByDom(el);
    if (existing) existing.dispose();
    const chart = window.echarts.init(el);
    chartRegistry.push(chart);
    return chart;
  }

  window.addEventListener('resize', () => {
    chartRegistry.forEach((c) => { try { c.resize(); } catch (_) {} });
  });

  function renderSparklineSvg(values, color) {
    if (!values || values.length < 2) return '';
    const w = 180, h = 32, pad = 2;
    const min = Math.min(...values), max = Math.max(...values);
    const span = max - min || 1;
    const pts = values.map((v, i) => {
      const x = pad + (i / (values.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<svg class="kpi-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts}"/></svg>`;
  }

  function exportCsv(filename, columns, rows) {
    const escapeCell = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = columns.map((c) => escapeCell(c.label)).join(';');
    const body = rows.map((r) => columns.map((c) => escapeCell(r[c.key])).join(';')).join('\n');
    const blob = new Blob([`\uFEFF${header}\n${body}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function createInteractiveTable(containerId, { columns, rows, pageSize = 15, searchInputId = null, exportBtnId = null, csvName = 'dados.csv' }) {
    const container = document.getElementById(containerId);
    if (!container) return { update: () => {} };
    let state = { rows: rows.slice(), query: '', sortKey: null, sortDir: 'asc', page: 1 };

    const getFiltered = () => {
      let data = state.rows;
      if (state.query) {
        const q = state.query.toLowerCase();
        data = data.filter((r) => columns.some((c) => String(r[c.key] ?? '').toLowerCase().includes(q)));
      }
      if (state.sortKey) {
        const k = state.sortKey;
        const dir = state.sortDir === 'asc' ? 1 : -1;
        data = data.slice().sort((a, b) => {
          const va = a[k], vb = b[k];
          if (va === null || va === undefined) return 1;
          if (vb === null || vb === undefined) return -1;
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
          return String(va).localeCompare(String(vb), 'pt-BR') * dir;
        });
      }
      return data;
    };

    const draw = () => {
      const filtered = getFiltered();
      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      state.page = Math.min(state.page, totalPages);
      const start = (state.page - 1) * pageSize;
      const slice = filtered.slice(start, start + pageSize);

      if (!filtered.length) {
        container.innerHTML = '<p class="page-meta">Nenhum registro corresponde ao filtro atual.</p>';
        return;
      }
      const thead = columns.map((c) => {
        const cls = c.numeric ? ' class="num"' : '';
        const arrow = state.sortKey === c.key ? (state.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
        return `<th data-key="${c.key}"${cls}>${c.label}${arrow}</th>`;
      }).join('');
      const tbody = slice.map((r) => {
        const tds = columns.map((c) => {
          const cls = c.numeric ? ' class="num"' : '';
          const val = c.render ? c.render(r[c.key], r) : (r[c.key] ?? '—');
          return `<td${cls}>${val}</td>`;
        }).join('');
        return `<tr>${tds}</tr>`;
      }).join('');

      container.innerHTML = `
        <table class="data-table"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>
        <div class="pager">
          <span>${filtered.length} linhas · Página ${state.page}/${totalPages}</span>
          <button type="button" class="btn-secondary" data-p="prev" ${state.page <= 1 ? 'disabled' : ''}>Anterior</button>
          <button type="button" class="btn-secondary" data-p="next" ${state.page >= totalPages ? 'disabled' : ''}>Próxima</button>
        </div>`;

      container.querySelectorAll('th[data-key]').forEach((th) => {
        th.addEventListener('click', () => {
          const key = th.getAttribute('data-key');
          if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
          else { state.sortKey = key; state.sortDir = 'asc'; }
          draw();
        });
      });
      container.querySelectorAll('button[data-p]').forEach((b) => {
        b.addEventListener('click', () => {
          state.page += b.getAttribute('data-p') === 'next' ? 1 : -1;
          draw();
        });
      });
    };

    if (searchInputId) {
      const inp = document.getElementById(searchInputId);
      if (inp) inp.addEventListener('input', (e) => { state.query = e.target.value; state.page = 1; draw(); });
    }
    if (exportBtnId) {
      const btn = document.getElementById(exportBtnId);
      if (btn) btn.addEventListener('click', () => exportCsv(csvName, columns, getFiltered()));
    }

    draw();
    return {
      update(newRows) {
        state.rows = newRows.slice();
        state.page = 1;
        draw();
      },
    };
  }

  document.addEventListener('DOMContentLoaded', initTheme);
  return { fetchJson, fmtNum, fmtPct, createChart, themePalette, modelPalette, hexToRgba, renderSparklineSvg, createInteractiveTable, exportCsv };
})();
