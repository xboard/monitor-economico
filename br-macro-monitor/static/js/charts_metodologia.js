document.addEventListener('DOMContentLoaded', async () => {
  const data = await BRMM.fetchJson('data/metodologia.json');

  BRMM.createInteractiveTable('freshness-table', {
    rows: data.series_freshness || [],
    pageSize: 20,
    columns: [
      { key: 'source', label: 'Fonte' },
      { key: 'id', label: 'Código / Endpoint' },
      { key: 'label', label: 'Descrição' },
      { key: 'latest_date', label: 'Data mais recente' },
      { key: 'earliest_date', label: 'Data mais antiga' },
      { key: 'rows', label: 'Registros', numeric: true, render: (v) => BRMM.fmtNum(v, 0) },
    ],
  });

  BRMM.createInteractiveTable('pipeline-table', {
    rows: data.pipeline_runs || [],
    pageSize: 15,
    columns: [
      { key: 'id', label: 'ID', numeric: true },
      { key: 'started_at', label: 'Início (UTC)' },
      { key: 'command', label: 'Comando' },
      { key: 'status', label: 'Status' },
      { key: 'rows_upserted', label: 'Linhas upsert', numeric: true, render: (v) => BRMM.fmtNum(v, 0) },
      { key: 'db_size_bytes', label: 'SQLite (MB)', numeric: true, render: (v) => (v ? BRMM.fmtNum(v / (1024 * 1024), 2) : '—') },
      { key: 'error_summary', label: 'Observações' },
    ],
  });
});
