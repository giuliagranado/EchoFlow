# Relatório Técnico Completo — EchoFlow

**Versão base:** `0.3.4` (branch local `main` e `app-desktop` no commit `53c0b2f`, sincronizada com `origin/main` `228bd5b`)\
**Repositório oficial:** https://github.com/giuliagranado/EchoFlow\
**Página pública:** https://giuliagranado.github.io/EchoFlow/\
**Quadro Kanban / Gestão:** https://github.com/users/GustavoGeminiano/projects/1\

---

## 1. Visão Geral do Projeto

O **EchoFlow** é uma plataforma local, híbrida e auditável de **automação de interface gráfica (GUI) sob controle humano** para **Windows (10/11)** e **Ubuntu (Wayland)**, conectando agentes de IA (**Codex**, **Claude Code**, **Antigravity (`agy`)**, APIs **OpenAI/Anthropic** e modelos locais via **Ollama**) a qualquer aplicativo desktop ou web por meio do **MCP (Model Context Protocol)**.

### O problema atacado
Equipes de operações, finanças, logística e análise de dados dependem de sistemas legados, planilhas (LibreOffice Calc / Excel) e ferramentas analíticas (Power BI) que não oferecem API ou integração direta. As abordagens existentes sofrem de dois extremos:
1. **Macros tradicionais por coordenadas fixas (`x, y`):** quebram quando a janela muda de posição, monitor ou escala DPI.
2. **Agentes visuais puros sem governança:** enviam capturas inteiras a cada clique (alto custo e latência) e operam mouse/teclado sem limites claros, sem aviso visual e sem auditoria verificável.

### A abordagem do EchoFlow
- **Camada reativa (rápida e barata):** opera via árvore de acessibilidade (`UIA3` no Windows / `AT-SPI2` no Ubuntu) com `elements`, `click_mark` e `target_act`, além de replay determinístico validado por recorte visual (`128×128 px`) e âncoras UIA.
- **Camada deliberativa (inteligente):** quando há ambiguidade, baixa confiança ou mudança de layout, escala para grounding visual (ex.: Ollama `LFM3-VL-2B`, Claude/Codex/OpenAI) ou devolve controle ao agente MCP conectado.
- **Governança e segurança:** controle físico desligado por padrão (exige opt-in `ECHOFLOW_DESKTOP=1`), consentimento obrigatório via portal no Ubuntu Wayland, borda visual de alerta no monitor (**DeskLens**), limites de tempo/passos, parada instantânea (`stop` / `Esc` / `Espaço`) com liberação segura de teclas e botões presos, e trilha completa em JSONL (`desktop.jsonl` / `browser.jsonl`) + capturas numeradas.

### Equipe
- **Gustavo Nascimento Geminiano** — Ubuntu (Wayland)
- **Arthur Galvão** — Windows
- **Giulia Dias Granado de Marques** — Windows
- **Adriane Costa** — Windows

---

## 2. Arquitetura Técnica

O sistema é organizado em **4 camadas desacopladas**:

```
┌────────────────────────────────────────────────────────────────────┐
│ 1. Interface Humana & API Local (app/)                             │
│    • UI Web/Desktop (HTML/CSS/JS + WebKit2GTK / Chromium app mode) │
│    • Servidor HTTP/SSE autenticado por token em 127.0.0.1          │
│    • Planejador pré-execução (/api/plan/prepare) + Memórias (.md)  │
└───────────────────────────────┬────────────────────────────────────┘
                                │
┌───────────────────────────────▼────────────────────────────────────┐
│ 2. Runners, Orquestração & Replay (scripts/)                       │
│    • harness-run.mjs (Codex, Claude, Agy CLI & ACP warm host)      │
│    • fast-run.mjs + orchestrator.mjs (APIs diretas / Ollama / VLM) │
│    • executor/act.mjs & route.mjs (UIA/AT-SPI2 + grounding visual) │
│    • task.mjs (gravação, pré-condições, replay e self-healing)     │
│    • virtual-memory.mjs (pesquisa web SSRF-safe + playbook em RAM) │
└───────────────────────────────┬────────────────────────────────────┘
                                │ MCP (stdio / Zod)
┌───────────────────────────────▼────────────────────────────────────┐
│ 3. Servidor MCP Tipado (src/)                                      │
│    • index.ts / server.ts -> diagnostics (sempre ativo)            │
│    • desktop.ts (ECHOFLOW_DESKTOP=1) -> desktop, target_act        │
│    • browser.ts (ECHOFLOW_BROWSER=1) -> browser (fixture isolada)  │
│    • profiles.ts -> eco | balanced | max                           │
└───────────────┬───────────────────────────────┬────────────────────┘
                │                               │
┌───────────────▼───────────────┐ ┌─────────────▼────────────────────┐
│ 4a. Worker Windows            │ │ 4b. Worker Ubuntu Wayland        │
│ • native/win-worker/ (Rust)   │ │ • scripts/desktop/portal.py      │
│   DXGI + GDI + UIA3 + SendInput│ │   xdg-desktop-portal + PipeWire │
│ • scripts/desktop/windows.ps1 │ │   + AT-SPI2 + libei/portal input │
│   (fallback PowerShell/Win32) │ │ • scripts/desktop/overlay.py     │
│ • scripts/desktop/overlay.ps1 │ │   + linux-raise.py               │
└───────────────────────────────┘ └──────────────────────────────────┘
```

### 2.1 Servidor MCP (`src/`)
- **`src/index.ts` e `src/server.ts`:** inicializam o servidor `McpServer` (`echoflow` `0.3.4`) em transporte `stdio`. Sempre expõem `diagnostics` (somente leitura) e condicionam `desktop`/`target_act` a `ECHOFLOW_DESKTOP=1` e `browser` a `ECHOFLOW_BROWSER=1`.
- **`src/desktop.ts`:**
  - Gerencia o ciclo de vida da sessão (`DesktopSession`), limites de sessão (`ECHOFLOW_SESSION_MS`, padrão 5 min; `ECHOFLOW_MAX_STEPS`, padrão 100 chamadas; `0` desativa), watchdog de processo pai (`ECHOFLOW_OWNER_PIDS`), arquivo de aborto (`ECHOFLOW_ABORT_FILE`), pasta de auditoria (`ECHOFLOW_AUDIT_DIR`) com recuperação segura de numeração (`readdir` + `{ flag: 'wx' }`).
  - **Ações suportadas:** `open`, `list_monitors`, `select_monitor`, `screenshot` (com `crop` 1:1, `maxWidth`, `scale`, `marks`), `elements`, `click_mark`, `move`, `move_relative`, `click`, `double_click`, `right_click`, `mouse_down`, `mouse_up`, `drag` (inclusive `toMonitor`), `scroll`, `type` (`clearFirst`), `key` (`repeat`, `holdMs`, `until`), `wait`, `wait_until` (`window_title_contains`, `element_appears`, `screen_changed`, `screen_stable`, `region_changed`, `region_stable`), `steps` (lote de 1 a 5 ações), `note` e `stop`/`close`.
  - **Percepção visual e memória de trabalho:** calcula `changedPct`, `netChangedPct`, detecta oscilação/estagnação (`noOpStreak`, `stalled`) e grava notas causais em `working-memory.md` na pasta de auditoria.
  - **Normalização de teclas (`normalizeKeyName`):** converte aliases comuns de LLMs e X11 (como `Return` → `Enter`, `Esc` → `Escape`, `Ctrl` → `Control`, `ArrowRight` → `Right`, `Win`/`Meta` → `Super`) antes da validação estrita.
  - **Schema compacto (`ECHOFLOW_COMPACT_SCHEMA=1`):** reduz a definição MCP de `desktop` e `target_act` para `< 700` bytes mantendo `desktopSchema.parse` e `targetActSchema.parse` completos no servidor.
- **`src/browser.ts`:** automação Playwright em navegador isolado restrito à origem loopback (`127.0.0.1`), com suporte a `open`, `fill`, `click`, `download`, `observe`, `elements`, `verified_steps` (1–5 passos com pós-condição) e `ECHOFLOW_COMPACT_SCHEMA=1`.
- **`src/profiles.ts`:**
  - `eco`: `1024 px` JPEG (`q=68`), `includeImageDefault: false` (prioriza acessibilidade), `claudeModel: haiku`, `agyEffort: low`, `mouseGlideMs: 0`.
  - `balanced`: `1280 px` JPEG (`q=75`), `includeImageDefault: true`, `claudeModel: sonnet`, `agyEffort: low`, `mouseGlideMs: 320`.
  - `max`: resolução nativa PNG (`q=90`), `includeImageDefault: true`, `claudeModel: sonnet`, `agyEffort: medium`, `mouseGlideMs: 420`.

### 2.2 Backends Nativos de Desktop
- **Windows (`native/win-worker/` + `scripts/desktop/windows.ps1`):**
  - `echoflow-win-worker.exe` (Rust) é selecionado automaticamente quando compilado (`npm run build:win-worker` ou baixado da Release `v0.3.4`), sendo **1,7× a 25,2× mais rápido** que o fallback em PowerShell (`15,6 ms` para captura 1080p PNG, `1,4 ms` para crop, `66,3 ms` para UIA3 em Chromium, `14,5 ms` para `-ReleaseOnly`).
  - Usa **DXGI Desktop Duplication** com fallback automático para **GDI `BitBlt`**, **UIA3 (`IUIAutomation`)**, DPI *per-monitor-v2* e entrada via `SendInput`/`SetCursorPos`.
  - Correção crítica de segurança na parada: `-ReleaseOnly` usa `GetAsyncKeyState(0x02)` (`Test-RightButtonDown`) para só soltar o botão direito se estiver realmente pressionado, evitando abrir menus de contexto ao parar.
  - Overlay visual **DeskLens** no Windows (`scripts/desktop/overlay.ps1`) e elevação verificada de janela (`scripts/desktop/win-raise.ps1`).
- **Ubuntu Wayland (`scripts/desktop/portal.py` + `overlay.py` + `linux-raise.py`):**
  - Usa `xdg-desktop-portal` (`ScreenCast` + `RemoteDesktop`) com persistência de token de restauração (`restore_token`), captura em PipeWire/RGB com encoding sob demanda (PNG/JPEG + crop 1:1), árvore de acessibilidade **AT-SPI2** (`elements` e `click_mark`), laço fechado `key.until` e overlay **DeskLens** nativo.

### 2.3 Motores de Execução, Grounding e Replay (`scripts/`)
- **Runners de CLI e ACP (`scripts/harness-run.mjs`, `scripts/acp-client.mjs`):**
  - Suporta `codex` (`codex exec --sandbox read-only --disable shell_tool --disable multi_agent`), `claude` e `agy` (via processo warm **ACP — Agent Client Protocol** com `AgyAcpSessionHost` ou modo `-p`).
  - Para jogos e tarefas contínuas (detectadas por `isGameOrContinuousGoal`), injeta regras de acordes simultâneos (`keys: ["d", "Right"]`), detecção de auto-obstrução e `key` com `until`. Para tarefas comuns de desktop/web, injeta regras concisas de eficiência (clicar direto na dock, usar `action="steps"`, evitar turnos só com `wait`).
- **Execução direta e Orquestrador (`scripts/fast-run.mjs`, `scripts/orchestrator.mjs`):**
  - Loop direto em processo para `openai`, `anthropic` e `local` (Ollama), com histórico deslizante de imagens (`ImageHistoryBuffer`) e suporte a equipe multi-motor (`orchestrator`: micro-motores especializados para grounding UIA/VLM, escalonador e juiz de conclusão).
- **Executor Híbrido e Roteador (`scripts/executor/act.mjs`, `scripts/executor/route.mjs`, `scripts/grounding/`):**
  - `target_act` tenta primeiro UIA/AT-SPI2 (`elements` sem imagem + `click_mark`, ~100 ms, zero tokens de visão), valida cache de âncora na sessão e só cai para grounding visual quando necessário.
- **Gravação e Replay Resiliente (`scripts/task.mjs`):**
  - Converte auditorias (`desktop.jsonl`) em tarefas reutilizáveis (`task.json`) com hash perceptual (`ahash`) de tela cheia e patch `128×128 px` ao redor do ponto de clique, além de âncoras UIA.
  - No replay, bloqueia cliques se a região da tela divergir (`precondition`), tenta autocorreção de 1 passo por âncora UIA ou VLM local e, se necessário, aciona fallback para `codex`, `claude` ou `agy`.
- **Memória Virtual em RAM (`scripts/virtual-memory.mjs`):**
  - Antes de iniciar (e em re-pesquisa quando há estagnação), busca dicas na web de forma protegida contra SSRF (`validateSafePublicUrl` bloqueia HTTP, loopback, IPs privados e redirecionamentos inseguros), sanitiza contra *prompt injection* e destila um playbook estruturado apenas em RAM.

---

## 3. Aplicativo Local (`app/`), UX e Design System

O aplicativo local (`npm run app` ou `npm run app:server`) combina um servidor Node (`app/server.mjs`, sem dependências pesadas de Electron, podendo abrir em **WebKit2GTK** via `app/native-window.py` ou no navegador do sistema em modo app) com uma interface web responsiva alinhada ao `DESIGN.md`:

- **Identidade visual (*transit-map*):**
  - Tema escuro padrão (`#0b0d11`) com alternância instantânea para tema claro (`#f3f6f4` + verde `#0b7a4f`), persistida em `localStorage` antes da primeira pintura.
  - Borda **DeskLens** ativa durante o controle do desktop (azul em execução, vermelha na parada).
  - Mapa de rota SVG ao vivo separando cada passo em três linhas (`code`, `uia`, `vision`).
- **Fluxo principal em 3 seções:**
  1. **Nova tarefa:** campo objetivo, exemplos laterais com desfazer, escolha direta de agente (`orchestrator`, `codex`, `claude`, `agy`, `openai`, `anthropic`, `local`), modo e monitor, toggle de **Memórias virtuais** e gaveta de opções avançadas (`profile` incluindo `auto`, e `timeoutMs` de 5 min até ilimitado).
  2. **Confirmar plano:** decomposição automática via `/api/plan/prepare` (`app/prompt-adapter.mjs` + `app/ai-helper.mjs`) em etapas editáveis (`↑`, `↓`, remover, `+ Adicionar etapa`, `↻ Replanejar com IA`), sem campo manual de critério de conclusão, com chips de memórias `.md` e avisos de pré-checagem.
  3. **Ao vivo & Tarefas salvas:** acompanhamento por SSE em tempo real, painel de resultado (`#run-outcome`), salvamento com `Enter`, extração de memórias `.md` (`POST /api/runs/:id/learn`), exclusão de tarefas salvas (`DELETE /api/tasks/:id`), preview com destaque vermelho para ações que **alteram conteúdo**, reconstrução de verificações (`/api/tasks/:id/repair`) e tela dedicada de **Memórias (`.md`)** (`app/memory-store.mjs`).
- **Preflight e Configurações (`app/env-setup.mjs`, `app/setup-assistant.mjs`):**
  - Painel recolhível de Configurações (com botão fixo `"Configurações"` / `"Configurar IA"` e remoção automática do sublinhado das abas principais quando aberto), instalação/login em 1 clique para Claude/Codex/Chromium, configuração de chaves API/Ollama, diagnóstico assistido por IA e ativação de `Espaço` global no Wayland.
- **Site estático (`site/`):** página de demonstração pública em HTTPS com replay real da execução CSV → Calc, simulação interativa do DeskLens e troca de tema.

---

## 4. Evolução do Projeto: Colegas vs. Nossa Frente

### 4.1 Principais entregas dos colegas (`origin/main` até `v0.3.4`)
- **Arthur Galvão e Giulia Granado:**
  - **Worker nativo em Rust (`native/win-worker/`):** captura DXGI/GDI, UIA3 nativo, entrada `SendInput`, pipeline de release Windows (`echoflow-win-worker-windows-x64.exe`), comparativo de desempenho (`docs/desempenho.md`).
  - **Windows DeskLens & Estabilidade Win32:** overlay nativo (`overlay.ps1`), elevação de janela verificada (`win-raise.ps1`), correção para `stop` não disparar menu de contexto (`Test-RightButtonDown`).
  - **Suítes de Benchmark e Evidências:** benchmark de 20 páginas (`fixtures/benchmark/`), fluxo multi-app CSV → LibreOffice Calc (`48` registros, `5/5` totais), verificação PBIR do Power BI em 6 níveis (`L1–L6`) e bateria do `agy` via ACP no Power BI (`8/8` etapas concluídas).
  - **Design System *transit-map* e Site (`site/` + `app/`):** redesign completo escuro/claro, mapa de rota SVG (`code`/`uia`/`vision`), breadcrumb `.flow`, exemplos laterais com desfazer, painel de resultado (`#run-outcome`), botão `Parar Esc` global no topo e proteção de segurança (`SECURITY.md`, CI com ações fixadas por SHA).
  - **`AgyAcpSessionHost` (`scripts/acp-client.mjs`):** host ACP persistente (warm), isolamento via `echoflow-app`, leitura de capturas JPEG na UI e permissão de leitura das imagens geradas pelo `agy`.

### 4.2 Principais entregas da nossa frente (Gustavo + IAs)
- **Base Linux/Wayland e Aplicativo Local:**
  - Backend Ubuntu Wayland (`portal.py`) com `xdg-desktop-portal`, PipeWire RGB sob demanda, AT-SPI2 (`elements`/`click_mark`), `wait_until`, `key.until`, multi-monitor (`ubuntu-multimonitor.md`) e `overlay.py`.
  - Aplicativo desktop standalone (`app/desktop.mjs`, `app/native-window.py`), preflight, instaladores, configuração persistente e suporte a motores diretos (`openai`, `anthropic`, `local`).
- **Camada de Inteligência, Memória e Movimento:**
  - **Memórias persistentes (`.md`)** em `app/memory-store.mjs` e **Memórias virtuais** em `scripts/virtual-memory.mjs` com busca SSRF-safe, playbook em RAM e re-pesquisa ao detectar estagnação.
  - **Orquestrador multi-motor (`scripts/orchestrator.mjs`)** e unificação do loop em `scripts/fast-run.mjs`.
  - **Percepção visual e `working-memory.md`:** `changedPct`, `netChangedPct`, alerta de estagnação/bate-e-volta e notas causais (`action="note"`).
  - **Movimento humano de mouse:** curvas suaves (Fitts/cúbicas) e arraste suave nos workers (`windows.ps1` e `portal.py`).
  - **Planejamento granular e ajustes de UX solicitados nesta conversa:**
    - Quebra atômica de etapas via `/api/plan/prepare` (`3cfb43e`), etapas editáveis na tela de confirmação e remoção do campo manual de critério de conclusão.
    - Exclusão de tarefas salvas (`DELETE /api/tasks/:id`, `981948c`).
    - Remoção da pílula `"Pronto"` no topo, manutenção do rótulo `"Configurações"` sem virar `"Fechar configurações"`, e remoção da linha azul das abas ao abrir Configurações (`661e75f`, `8be222c`).
    - Sincronização completa da branch local com `origin/main` `v0.3.4` (`d77ea02`), mantendo 100% dos avanços de ambas as frentes.
- **Diagnóstico e Correção Completa do Antigravity (`agy`) via ACP (nesta sessão):**
  1. **`4dbaecf` — Carregamento *eager* no ACP + nomes únicos + detecção de 0 passos:** descobriu nos logs do `agy 1.5.16` que schemas `> ~1 KB` (`desktop.json` com `9.643 B`) eram desabilitados como ferramentas *lazy*; criado `ECHOFLOW_COMPACT_SCHEMA=1` (`< 700 B` mantendo validação Zod completa no servidor), nomes únicos por sessão no host warm (`echoflow-app`, `echoflow-app-2`…) evitando colisão `echoflow-app_<hash>`, captura de `agent_message_chunk` e erro explícito quando `agy` falha com 0 passos.
  2. **`d219eca` — Desempenho do `agy` equivalente ao `codex`:** alterou `PROFILES.balanced.agyEffort` para `'low'` (evitando 98 s de espera em `gemini-4-neon-medium`), adicionou `normalizeKeyName` para aliases como `Return`/`Esc`/`Ctrl`/`Arrow*`, priorizou a chamada direta da ferramenta nativa *eager* (`mcp_<server>_desktop`), separou regras de jogos (Fireboy/Watergirl) das regras enxutas de eficiência para tarefas comuns no desktop e corrigiu contagem de `agyMediaReads` no ACP.
  3. **`53c0b2f` — Planejamento por etapas no `agy`:** corrigiu `extractTextFromJsonl` e `runTextJsonTurn` em [app/ai-helper.mjs](file:///home/geminiano/Documents/projects/EchoFlow/app/ai-helper.mjs) para ler `ev.result.text` e `r.finalText` do ACP (antes o JSON do plano era ignorado e caía no fallback heurístico de 2 etapas).

---

## 5. Métricas, Evidências e Estado de Verificação

### 5.1 Evidências versionadas em `docs/metricas.md` e `docs/evidence/`
- **69 execuções registradas em `docs/metricas.md`** (**65 sucessos**, **4 falhas preservadas**):
  - **Codex (Ubuntu, 1 tela):** `10/10` no desktop real (`~234–266 ms` de latência de ação).
  - **Codex (Ubuntu, 2 telas):** `9/10` no desktop real.
  - **Claude Code (Windows 11):** `10/10` no desktop real (`~298–311 ms`/ação, ~US$ 0,11–0,16 por execução) e `10/10` no navegador isolado.
  - **Antigravity (`agy`):** `9/10` no desktop real Ubuntu (`~247–269 ms`/ação) e `9/10` no navegador isolado Windows (`~90–112 ms`/ação).
  - **Multi-app (Windows, Claude Code):** CSV → LibreOffice Calc em `114,5 s` (`48` registros, `5/5` totais validados).
  - **Power BI (Windows):** `6/6` níveis PBIR (`L1–L6`) com Claude Code e `8/8` etapas concluídas em `11` execuções (`3` falhas registradas) com `agy` 1.5.20 (`gemini-4-neon-low`) pelo app local.
  - **Replay resiliente (`task.mjs`):** `10/10` com verificação de pré-condição visual `128×128 px` e autocorreção UIA.
  - **Grounding local (`LFM3-VL-2B`):** `50/50` no conjunto sintético fácil, `26/40` em tela real do Calc e `8/40` em tela real do Power BI.

### 5.2 Estado atual da suíte automatizada (verificado no Linux em `53c0b2f`)
- **`npm run check` (`tsc --noEmit`):** aprovado sem erros.
- **`npm test`:** **179** testes aprovados, **0** falhas (**5** testes exclusivos de Windows/Rust ignorados automaticamente no Linux).
- **`node --test e2e/app.test.mjs`:** **3/3** testes E2E do app (tema escuro/claro e `320 px`, fluxo completo de 3 telas, parada tardia e exclusão de tarefa) aprovados no Chromium headless. *(Na suíte completa `npm run test:browser`, os **14/14** testes E2E passaram imediatamente antes do último ajuste pontual em `app/ai-helper.mjs`.)*

### 5.3 Pendências conhecidas / Próximas validações
- Validar a branch `main` atual (`53c0b2f`) diretamente no **Windows 10/11** (`npm ci`, `npm run build`, opcional `npm run build:win-worker`, `npm test`, `npm run app`) para exercitar os 5 testes Windows/Rust e as correções recentes do `agy` no Windows.
- Bateria formal de 10 rodadas do `agy` no desktop real Windows e validação em 2 telas no Ubuntu para o `agy`.
- Arraste entre monitores e hotplug de monitores no Windows.
- Publicar (`git push`) as alterações locais da `main` quando desejado (a branch `main` local está 31 commits à frente de `origin/main` após o merge com `v0.3.4` e as evoluções da frente `app-desktop`).

---

## 6. Mapa de Arquivos e Comandos Principais

### Estrutura resumida do repositório
- **`src/`:** núcleo do servidor MCP (`index.ts`, `server.ts`, `desktop.ts`, `browser.ts`, `profiles.ts`).
- **`native/win-worker/`:** worker nativo Windows em Rust (`Cargo.toml`, `src/worker.rs`, `src/proto.rs`, `src/imaging.rs`, `src/geom.rs`, `src/win/`).
- **`app/`:** interface e servidor do app local (`server.mjs`, `index.html`, `app.js`, `styles.css`, `desktop.mjs`, `native-window.py`, `prompt-adapter.mjs`, `ai-helper.mjs`, `memory-store.mjs`, `env-setup.mjs`, `setup-assistant.mjs`).
- **`scripts/`:** runners (`harness-run.mjs`, `acp-client.mjs`, `fast-run.mjs`, `orchestrator.mjs`), executor/grounding (`executor/`, `grounding/`), replay (`task.mjs`), memória virtual (`virtual-memory.mjs`), trabalhadores desktop (`desktop/portal.py`, `desktop/windows.ps1`, `desktop/overlay.*`, `desktop/*-raise.*`), audit/métricas (`audit-report.mjs`, `metrics.mjs`), benchmarks (`powerbi/`, `multiapp/`, `acceptance-server.mjs`) e instaladores (`install.sh`, `install.ps1`, `build-bundle.mjs`).
- **`site/`:** página pública estática com replay interativo e design *transit-map*.
- **`test/` e `e2e/`:** testes unitários, de protocolo MCP, PowerShell/Python e testes E2E em Playwright.
- **`docs/`:** arquitetura, guias de uso, métricas, evidências versionadas e memória de sprints/roadmap (`docs/projeto/`).

### Comandos úteis
```sh
npm run app              # Inicia o app local (interface gráfica + servidor)
npm run app:server       # Inicia apenas o servidor HTTP/SSE do app
npm run check            # Verificação de tipos TypeScript (tsc --noEmit)
npm test                 # Compila e executa os testes unitários e de contrato
npm run test:browser     # Executa os 14 testes E2E no Chromium
npm run diagnose         # Testa handshake MCP real (diagnostics)
npm run build:win-worker # Compila o worker Rust nativo no Windows
npm run audit:report     # Gera resumo legível de um arquivo desktop.jsonl
npm run metrics          # Atualiza docs/metricas.md a partir de docs/evidence/
```
