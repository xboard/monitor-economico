# br-macro-monitor

Monitor macroeconômico quantitativo brasileiro construído em **Python 3.13 + `uv`**, utilizando **SQLite** como fonte única da verdade (`data/macro_monitor.db`), automação completa via **GitHub Actions** e publicação de um **site estático multi-página em HTML/CSS/JavaScript (Apache ECharts 5)** no **GitHub Pages**.

## Decisões Arquiteturais

1. **SQLite como fonte única da verdade + versionamento compacto no Git:**
   - Durante a coleta (`ingest`), o banco opera com `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL` e `UPSERT` idempotente por chave natural.
   - Ao final do comando `run-all`, executa-se `PRAGMA wal_checkpoint(TRUNCATE)`, conversão para `journal_mode = DELETE`, `VACUUM`, `ANALYZE` e `PRAGMA integrity_check`, garantindo ausência de arquivos `-wal`/`-shm` e arquivo compacto (< 50 MB).
   - Tabelas pesadas do Focus passam por retenção inteligente (`focus_retention_days` e `tesouro_retention_days`), mantendo histórico denso recente e fechamentos históricos sem inflar o repositório.
2. **JSONs estáticos otimizados para GitHub Pages:**
   - O navegador nunca baixa o arquivo `.db` inteiro: o comando `report` exporta snapshots leves em `site/data/*.json` e renderiza 6 páginas HTML via **Jinja2**.
   - Visualizações usam **Apache ECharts 5** (CDN com versão fixada `5.6.0` e `defer`), tema claro/escuro persistido em `localStorage`, tabelas ES6 com busca/ordenação/paginação e exportação CSV client-side.
3. **Histórico append-only e reconciliação Previsto × Real:**
   - As tabelas `forecast_runs`, `scenario_forecasts` e `scenario_trajectories` nunca sobrescrevem previsões passadas (exceto com `--force`).
   - O comando `backfill-history` reconstrói snapshots mensais passados estritamente sem *look-ahead bias* (`run_type = 'backfill_walk_forward'`), permitindo avaliar imediatamente MAE, RMSE, MAPE, Bias, Hit Rate, Cobertura 80%/95%, Brier Score e Skill vs. Focus/Naive.
4. **Atenção crítica ao BCB Focus (API Olinda):**
   - O endpoint mensal de câmbio utiliza o nome exato no **singular**: `ExpectativaMercadoMensais` (e validação defensiva opcional contra `Expectativas().describe()`).

## Execução Local com `uv`

```bash
# 1. Instalar dependências e ambiente Python 3.13
uv sync --all-extras

# 2. (Opcional) Configurar chave FRED no ambiente
export FRED_API_KEY="sua_chave_fred"

# 3. Primeira execução completa (coleta, build, outlook, validação e site estático)
uv run macro-monitor run-all

# 4. Reconstruir 24 meses de histórico walk-forward e atualizar o site
uv run macro-monitor backfill-history --months 24
uv run macro-monitor validate
uv run macro-monitor report

# 5. Consultar saúde do pipeline e tamanho do SQLite
uv run macro-monitor status
```

Para inspecionar o site estático localmente:

```bash
python -m http.server --directory site 8080
```

## Testes e Qualidade

```bash
uv run ruff check src tests
uv run mypy src
uv run pytest
```

## Configuração no GitHub (Pages + Actions)

1. **Ativar GitHub Pages:**
   - Acesse **Settings → Pages**.
   - Em **Build and deployment → Source**, selecione **GitHub Actions**.
2. **Conceder permissão de escrita ao Actions (para commitar `data/macro_monitor.db`):**
   - Acesse **Settings → Actions → General → Workflow permissions**.
   - Marque **Read and write permissions** e salve.
3. **Secret opcional `FRED_API_KEY`:**
   - Acesse **Settings → Secrets and variables → Actions → New repository secret**.
   - Crie `FRED_API_KEY` (opcional; na ausência, o coletor faz fallback automático para o CSV público `fredgraph.csv`).
4. **Primeira carga histórica pelo Actions:**
   - Vá em **Actions → Update & Deploy BR Macro Monitor → Run workflow**.
   - Marque `run_backfill: true` na primeira execução para popular os últimos 24 meses de histórico walk-forward.

---
*Aviso: conteúdo exclusivamente informativo e educacional. Não constitui recomendação individual de investimento.*
