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
      realized: dark ? '#22c55e' : '#15803d',
      regra: dark ? '#3b82f6' : '#1d4ed8',
      regraPess: dark ? '#ef4444' : '#dc2626',
      regraOpt: dark ? '#22d3ee' : '#0891b2',
      ml: dark ? '#facc15' : '#d97706',
      bvar: dark ? '#e879f9' : '#c026d3',
      focus: dark ? '#a3a3a3' : '#525252',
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

  function buildBreakevenChartOption(rows, { xKey = 'ref_month', includeIpca = true } = {}) {
    const p = themePalette();
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const isNum = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
    const showCompDots = rows.length <= 160;

    const buildPair = (name, valKey, compKey, color, markLine) => {
      const solidData = rows.map((r) => (isNum(r[valKey]) && Number(r[compKey]) !== 1 ? Number(r[valKey]) : null));
      const isCompAt = (idx) => idx >= 0 && idx < rows.length && isNum(rows[idx][valKey]) && Number(rows[idx][compKey]) === 1;
      let hasComp = false;
      const compData = rows.map((r, idx) => {
        if (!isNum(r[valKey])) return null;
        if (isCompAt(idx)) {
          hasComp = true;
          return showCompDots
            ? { value: Number(r[valKey]), symbol: 'emptyCircle', symbolSize: 4 }
            : Number(r[valKey]);
        }
        if (isCompAt(idx - 1) || isCompAt(idx + 1)) {
          return showCompDots
            ? { value: Number(r[valKey]), symbol: 'none' }
            : Number(r[valKey]);
        }
        return null;
      });

      const out = [
        {
          name,
          type: 'line',
          data: solidData,
          smooth: false,
          showSymbol: false,
          z: 3,
          lineStyle: { color, width: 2.3, type: 'solid' },
          itemStyle: { color },
          ...(markLine ? { markLine } : {}),
        },
      ];
      if (hasComp) {
        out.push({
          name,
          type: 'line',
          data: compData,
          smooth: false,
          showSymbol: showCompDots,
          z: 2,
          lineStyle: { color, width: 1.9, type: [4, 3], opacity: 0.72 },
          itemStyle: { color, opacity: 0.78 },
        });
      }
      return out;
    };

    const metaLine = {
      silent: true,
      symbol: 'none',
      lineStyle: { color: p.muted, type: 'dashed', width: 1 },
      data: [{ yAxis: 3.0, label: { formatter: 'Meta 3%', position: 'insideEndTop', color: p.muted, fontSize: 11 } }],
    };

    const name2y = 'Inflação Implícita 2a (%)';
    const name5y = 'Inflação Implícita 5a (%)';
    const nameFocus = 'Focus IPCA 12m (%)';
    const nameIpca = 'IPCA 12m (%)';
    const compKeyByName = {
      [name2y]: 'tesouro_be_2y_comp',
      [name5y]: 'tesouro_be_5y_comp',
    };

    const series = [
      ...buildPair(name2y, 'tesouro_be_2y', 'tesouro_be_2y_comp', p.primary, metaLine),
      ...buildPair(name5y, 'tesouro_be_5y', 'tesouro_be_5y_comp', p.warn, null),
      {
        name: nameFocus,
        type: 'line',
        data: rows.map((r) => (isNum(r.focus_ipca_12m) ? Number(r.focus_ipca_12m) : null)),
        smooth: true,
        showSymbol: false,
        z: 2,
        lineStyle: { color: p.ok, width: 1.6, type: [6, 4] },
        itemStyle: { color: p.ok },
      },
    ];
    const legendData = [name2y, name5y, nameFocus];
    if (includeIpca) {
      series.push({
        name: nameIpca,
        type: 'line',
        data: rows.map((r) => (isNum(r.ipca_12m) ? Number(r.ipca_12m) : null)),
        smooth: true,
        showSymbol: false,
        z: 1,
        lineStyle: { color: p.neutral, width: 1.4, type: 'dotted' },
        itemStyle: { color: p.neutral },
      });
      legendData.push(nameIpca);
    }

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          if (!params || !params.length) return '';
          const idx = params[0].dataIndex;
          const row = rows[idx] || {};
          const lines = [`<strong>${esc(params[0].axisValue || '')}</strong>`];
          const seen = new Set();
          params.forEach((pt) => {
            if (!pt.seriesName || seen.has(pt.seriesName)) return;
            const rawVal = typeof pt.value === 'object' && pt.value !== null ? pt.value.value : pt.value;
            if (!isNum(rawVal)) return;
            seen.add(pt.seriesName);
            const cKey = compKeyByName[pt.seriesName];
            const isComp = cKey && Number(row[cKey]) === 1;
            const tag = isComp ? ' <span style="opacity:0.75;font-size:0.85em;">(curva compl.)</span>' : '';
            lines.push(`${pt.marker}${esc(pt.seriesName)}: <strong>${fmtNum(rawVal, 2)}%</strong>${tag}`);
          });
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, data: legendData, textStyle: { color: p.muted } },
      grid: { left: 48, right: 24, top: 36, bottom: 52 },
      xAxis: { type: 'category', data: rows.map((r) => r[xKey]), axisLabel: { color: p.muted } },
      yAxis: {
        type: 'value',
        scale: true,
        axisLabel: { color: p.muted, formatter: '{value}%' },
        splitLine: { lineStyle: { color: p.grid } },
      },
      dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 8 }],
      series,
    };
  }

  document.addEventListener('DOMContentLoaded', initTheme);
  return { fetchJson, fmtNum, fmtPct, createChart, themePalette, modelPalette, hexToRgba, renderSparklineSvg, createInteractiveTable, exportCsv, buildBreakevenChartOption };
})();
