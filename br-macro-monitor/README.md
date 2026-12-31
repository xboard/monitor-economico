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

## Simulador de Tesouro Direto (`Calculadora → Tesouro Direto`)

O módulo de **Tesouro Direto** calcula integralmente no navegador o **PU de mercado estimado**, a **taxa de saída projetada**, a decomposição do retorno (**Carry**, **Roll-down**, **MtM**, **Spread C×V**, **Custódia B3**, **Corretora** e **IOF/IR**) e métricas de risco (**Duration**, **Convexidade**, **DV01** e **Break-even**) a partir das taxas e PUs oficiais do Tesouro Nacional.

### Como funciona a estimativa de valor de mercado (MtM) e a propagação macro

- **Premissas base (`Selic base` e `IPCA base`):** definem o carrego (*carry*) e a projeção do VNA (índice de inflação) do título até a data de saída. Ao abrir a página, são inicializadas automaticamente a partir do último patamar macro do Monitor.
- **Choques (`Choque Selic`, `Choque IPCA projetado`, `Choque paralelo nominal`, `Choque juro real IPCA+`, `Inclinação / Twist` e `Choque ágio/deságio Selic`):** deslocam a curva de juros na data de saída e disparam a marcação a mercado (MtM).
- **Propagação macro (`Propagar choques de Selic e IPCA à curva de mercado (MtM)`):** quando marcada (padrão), choques de **Selic** e **IPCA** também deslocam a taxa de saída dos títulos Prefixados e indexados à inflação de forma amortecida pelo prazo remanescente. Quando desmarcada, apenas os sliders explícitos de curva (`paralelo nominal`, `juro real`, `twist` e `ágio/deságio LFT`) alteram o PU de saída.
- **Dinâmica do choque (`Choque imediato` vs. `Choque gradual`):** em **Choque imediato (`t = 0+`)**, 100% do choque de curva e de Selic/IPCA entra logo após a compra (medindo o pior estresse de marcação a mercado e *drawdown* inicial). Em **Choque gradual (rampa linear)**, os choques evoluem linearmente de 0% na compra até 100% na data de saída (carrego médio = base + ½ do choque), simulando ciclos progressivos ao longo do horizonte.
- **Presets do Monitor (252 DU):** os botões **Monitor: Pessimista**, **Monitor: Base** e **Monitor: Otimista** aplicam em 1 clique as projeções de 252 DU de **Selic**, **IPCA** e **DBGG/PIB** do próprio Monitor, evitando dupla contagem quando a propagação macro está ativa (somando apenas o prêmio fiscal residual nos sliders de curva).
- **Onde ler o valor de mercado e o drawdown projetados:** no card **PU de mercado estimado** (com variação % frente ao PU atual e `Δ bps` da taxa de saída), no card **Maior drawdown simulado** (queda % e em R$, data do fundo e data do pico anterior), no marcador vermelho e tooltip do gráfico de **Evolução** e nas colunas **Taxa saída** / **PU saída est.** do **Comparador (2–4 títulos)**.

### Exemplos Práticos de Cenários

#### Cenário 1 — Estresse Inflacionário e Juro Alto (IPCA a 7% a.a. e Selic em 15%)
*Objetivo:* estimar o **PU de mercado**, a taxa de saída e a marcação a mercado de Prefixados e IPCA+ em resgate antecipado sob repique de inflação e Selic restritiva.

- **Configuração:**
  - Mantenha **Selic base** e **IPCA base** nos valores atuais carregados (ex.: `12,5%` e `4,5%`).
  - Deixe **Propagar choques de Selic e IPCA à curva de mercado (MtM)** **marcado**.
  - Ajuste **Choque Selic (bps)** para `+250` (`12,5% + 2,50% = 15,0% a.a.`) e **Choque IPCA projetado (p.p.)** para `+2,50` (`4,5% + 2,5% = 7,0% a.a.`).
  - *(Opcional — prêmio fiscal extra)* Adicione `+50 bps` em **Choque paralelo nominal** e `+40 bps` em **Choque juro real IPCA+**, ou clique diretamente em **Monitor: Pessimista** para carregar o cenário completo do Monitor.
  - Em **Título Individual**, escolha um *Tesouro Prefixado* (ex.: 2029) ou *Tesouro IPCA+* (ex.: 2035) e selecione horizonte `1 ano` (ou data personalizada antes do vencimento).
- **O que observar:**
  - No **Prefixado**, a propagação de Selic + IPCA abre a taxa nominal de saída e pressiona o **PU de mercado estimado** para baixo (barra negativa de **MtM (choque)** na *Decomposição do resultado*).
  - No **IPCA+**, o VNA corrige mais rápido com inflação a 7% (**Carry** maior), amortecendo parcialmente a abertura do juro real.
  - No tooltip do gráfico **Evolução**, inspecione o PU estimado mês a mês até a saída e compare os **Break-evens** (lucro zero e vs. Selic).

#### Cenário 2 — Ciclo de Corte de Juros + Empinamento da Curva (*Twist*) e Cupons Semestrais
*Objetivo:* simular fechamento de taxas curtas/médias com risco de abertura na ponta longa (*steepening*), avaliando impacto de **reinvestimento de cupons** e **taxa de corretora**.

- **Configuração:**
  - Com **Selic base** em `12,5%` e **IPCA base** em `4,5%`, defina **Choque Selic (bps)** = `-300` (Selic efetiva `9,5%`) e **Choque IPCA projetado (p.p.)** = `-0,75` (IPCA efetivo `3,75%`).
  - Ajuste **Choque paralelo nominal (bps)** = `-100`, **Choque juro real IPCA+ (bps)** = `-75` e **Inclinação / Twist da curva (bps)** = `+150` (pivô em `3,5 anos`: fecha ainda mais os vencimentos curtos e abre os longos).
  - Fixe **Reinvestimento de cupons (% a.a.)** em `9,0` (em vez de vazio = Selic efetiva) e teste **Taxa corretora (% a.a.)** em `0,10` para medir o arrasto operacional frente à taxa zero.
  - Deixe **Propagar choques de Selic e IPCA à curva de mercado (MtM)** **marcado**.
  - Abra o modo **Comparador (2–4 títulos)** com `1 Selic + 1 Prefixado curto + 1 IPCA+ c/ Juros Semestrais + 1 IPCA+ longo` no horizonte de `2 anos`.
- **O que observar:**
  - Na tabela do **Comparador**, veja lado a lado como a **Taxa saída** e o **PU saída est.** favorecem vértices curtos/médios frente aos muito longos sob *twist* positivo.
  - No modo **Título Individual**, explore a **Matriz 2D** alternando entre `Horizonte × Choque` e `IPCA × Choque`, a curva **Payoff × Choque** (convexidade vs. aproximação linear por Duration) e a tabela **Fluxos & Impostos** (tributação regressiva de IR sobre cada cupom semestral).

#### Cenário 3 — Estresse Técnico de Liquidez (Deságio LFT) + Cesta de Longo Prazo com RendA+ / Educa+
*Objetivo:* isolar choques manuais da curva (**propagação automática desmarcada**), simular abertura de deságio no Tesouro Selic e testar regras de isenção de custódia B3 em uma **Cesta Personalizada**.

- **Configuração:**
  - **Desmarque** a caixa **Propagar choques de Selic e IPCA à curva de mercado (MtM)** para controlar cada fator de taxa de forma 100% manual e independente.
  - Ajuste **Choque ágio/deságio Selic (bps)** = `+30` (simula estresse técnico temporário de liquidez na LFT), **Choque paralelo nominal (bps)** = `+150`, **Choque juro real IPCA+ (bps)** = `+125` e **Choque IPCA projetado (p.p.)** = `+1,50`.
  - Confira **Salário mínimo ref. (R$)** (ex.: `1518`), que governa o teto mensal de isenção de custódia B3 para **Tesouro RendA+** (`6 SM`) e **Tesouro Educa+** (`4 SM`) quando levados até o vencimento.
  - Acesse **Cesta Personalizada**, carregue o preset **Escada** (ou monte sua alocação combinando *Tesouro Selic* + *IPCA+ médio* + *Tesouro RendA+*) e alterne o horizonte da cesta entre `6 meses` e `No vencimento`.
- **O que observar:**
  - Em horizontes curtos (`6 meses`), o deságio de `+30 bps` reduz o retorno inicial da LFT enquanto o resgate antecipado de *RendA+*/*Educa+* incorre em custódia B3 diferenciada e alíquota maior de IR.
  - Ao mudar o horizonte para `No vencimento`, o risco de marcação a mercado desaparece, a isenção de custódia B3 até `6 SM`/`4 SM` entra em vigor e o resumo da cesta mostra a **Duration** e o **DV01 agregados** de toda a carteira.

---
*Aviso: conteúdo exclusivamente informativo e educacional. Não constitui recomendação individual de investimento.*
