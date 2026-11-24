# EchoFlow App — Protótipo Local (CP6: PDF-38 a PDF-44)

Interface web local servida pelo próprio EchoFlow para digitar tarefas livres, confirmar critérios de pronto antes de executar, acompanhar capturas e passos do agente em tempo real via SSE, salvar trajetórias como `task.json` e reexecutar tarefas gravadas após preview explícito.

---

## PDF-39 — Escolha de framework e alternativas rejeitadas

### Decisão adotada

**Servidor `node:http` nativo do Node.js (≥ 20) + uma página estática HTML/CSS/JS em `app/` (`index.html`, `styles.css`, `app.js`), sem novas dependências npm e sem etapa de build.**

Motivos:

1. **Zero dependências novas e zero build step**: o repositório já depende de Node.js ≥ 20; manter `app/` em HTML/CSS/JS padrão elimina bundlers, compilação extra de frontend no CI e risco de quebra de cadeia de dependências.
2. **Integração direta com o ecossistema EchoFlow**: `app/server.mjs` importa diretamente as funções de [`scripts/task.mjs`](../scripts/task.mjs) (`recordTask`, `replayTask`, `validateTask`) e dispara [`scripts/harness-run.mjs`](../scripts/harness-run.mjs) e o servidor MCP (`dist/index.js`) no mesmo runtime.
3. **Streaming nativo via SSE**: `Server-Sent Events` sobre `node:http` entrega novas linhas de `desktop.jsonl` / `browser.jsonl` e URLs de PNGs sem WebSockets nem bibliotecas extras.
4. **Portabilidade imediata entre Ubuntu e Windows**: funciona igualmente nos dois sistemas sem toolchain adicional.

### Alternativas rejeitadas

| Alternativa | Por que foi rejeitada |
| --- | --- |
| **React + Vite** | Exigiria adicionar múltiplas dependências (`react`, `react-dom`, `vite`, plugins) e uma etapa extra de build/watch no `package.json`, CI e instaladores. Para 5 telas lineares com estado local simples, o custo de manutenção e build não traz ganho proporcional. |
| **Tauri** | Exigiria toolchain Rust (`cargo`/`rustc`) e dependências nativas por sistema (WebView2 no Windows, WebKitGTK no Ubuntu), além de empacotamento binário por plataforma. Como o EchoFlow já requer Node.js ≥ 20 para o servidor MCP e Playwright, Tauri duplicaria complexidade sem eliminar o requisito de Node. |

---

## PDF-38 — Wireframes das 5 telas

O visual adota tema escuro **liquid glass** (painéis translúcidos com `backdrop-filter: blur(...)`, bordas especulares suaves e gradientes frios) sobre fundo animado sutil (orbes em deriva lenta + textura ASCII discreta), respeitando `prefers-reduced-motion` e navegação completa por teclado (`Tab`, setas nas abas, `Alt+1..5`).

### Tela 1 — Nova tarefa (PDF-38 / PDF-40)

```text
+-------------------------------------------------------------------------+
| [EF] EchoFlow (127.0.0.1)   [1 Nova][2 Critério][3 Ao vivo][4 Salvas][5]|
+-------------------------------------------------------------------------+
| TELA 1 · NOVA TAREFA                                                    |
|                                                                         |
| Objetivo da tarefa                                                      |
| +---------------------------------------------------------------------+ |
| | Ex.: Preencher EchoFlow OK, confirmar e baixar o CSV...             | |
| +---------------------------------------------------------------------+ |
| [Exemplo: Fixture EchoFlow] [Exemplo: Inspeção somente leitura]         |
|                                                                         |
| Harness de IA        Modo de execução        Monitor (list_monitors)    |
| [ Claude Code   v ]  [ Desktop real    v ]   [ Monitor 0 (1920x1080) v] |
|                                               (Detectar monitores)      |
|                                                                         |
|                                  [ Iniciar — revisar critério de pronto]|
+-------------------------------------------------------------------------+
```

### Tela 2 — Confirmar critério de pronto (PDF-42)

```text
+-------------------------------------------------------------------------+
| TELA 2 · CRITÉRIO DE PRONTO                                             |
|                                                                         |
| [ Objetivo informado ]             [ Claude Code · Desktop · Monitor 0 ]|
|                                                                         |
| Critério de pronto proposto (editável)                                  |
| +---------------------------------------------------------------------+ |
| | Concluído quando a captura final no desktop real (monitor 0)...     | |
| +---------------------------------------------------------------------+ |
|                                                                         |
| Verificações sugeridas:                                                 |
|  - Texto inserido no campo correto e confirmação visível na tela        |
|  - Sessão do desktop real encerrada com stop ao concluir                |
|                                                                         |
| [x] Confirmo este critério de pronto e autorizo iniciar a execução      |
|                                                                         |
|                           [ Voltar e editar ]  [ Confirmar e executar ] |
+-------------------------------------------------------------------------+
```

### Tela 3 — Execução ao vivo (PDF-40)

```text
+-------------------------------------------------------------------------+
| TELA 3 · EXECUÇÃO AO VIVO                       [ ■ PARAR AGORA (STOP) ]|
| (Em execução) (Claude Code · Desktop · Monitor 0) (4 passos) (SSE ativo)|
|                                                                         |
| +------------------------------------+ +------------------------------+ |
| | Captura ao vivo  [x] Seguir último | | Passos recebidos (SSE)       | |
| |                                    | | #1 open            620 ms ok | |
| |        [ PNG da auditoria ]        | | #2 click (420,310) 310 ms ok | |
| |                                    | | #3 type "Echo..."  280 ms ok | |
| | Passo 3: type · 280 ms             | | #4 click (510,410) 295 ms ok | |
| +------------------------------------+ | > Saída do harness (logs)    | |
|                                        +------------------------------+ |
| [ Salvar trajetória como task.json ]  [ Nome (opcional) ] [Salvar tarefa]|
+-------------------------------------------------------------------------+
```

### Tela 4 — Tarefas salvas (PDF-41)

```text
+-------------------------------------------------------------------------+
| TELA 4 · TAREFAS SALVAS (task.json)                 [ Atualizar lista ] |
|                                                                         |
| +---------------------------------+ +---------------------------------+ |
| | [Desktop real] [6 passos]       | | [Navegador fixture] [5 passos]  | |
| | [2 altera conteúdo]             | | [1 altera conteúdo]             | |
| | confirmar-echoflow              | | baixar-csv-fixture              | |
| | Critério: ...                   | | Critério: ...                   | |
| | [Visualizar preview e reexecutar] | [Visualizar preview e reexecutar]|
| +---------------------------------+ +---------------------------------+ |
+-------------------------------------------------------------------------+
```

### Tela 5 — Preview antes de alterar (PDF-43)

```text
+-------------------------------------------------------------------------+
| TELA 5 · PREVIEW ANTES DE ALTERAR     [Desktop real][4 passos][2 altera]|
| Critério registrado: ...                                                |
|                                                                         |
| +-----------+---------------------------------------------------------+ |
| | [Thumb 1] | Passo 1 · open                                          | |
| |           | Expectativa: Hash visual PNG a1b2c3... (limiar <= 16)   | |
| +-----------+---------------------------------------------------------+ |
| +-----------+---------------------------------------------------------+ |
| | [Thumb 2] | Passo 2 · type   [ altera conteúdo · Digita texto... ]  | |
| |  (destaque| Parâmetros: text="EchoFlow OK"                          | |
| |   âmbar)  | Expectativa: Hash visual PNG d4e5f6... (limiar <= 16)   | |
| +-----------+---------------------------------------------------------+ |
|                                                                         |
| Fallback em caso de desvio: [ Sem fallback / Claude Code / Antigravity ]|
| [x] Revisei todos os passos — incluindo "altera conteúdo" — e confirmo  |
|                                                                         |
|                       [ Voltar às tarefas ] [ Confirmar e reexecutar ]  |
+-------------------------------------------------------------------------+
```

---

## Segurança local

- **Bind exclusivo em loopback**: o servidor escuta apenas em `127.0.0.1` (padrão `4320`, ajustável por `--port` ou `ECHOFLOW_APP_PORT`).
- **Proteção contra DNS rebinding**: toda requisição valida o cabeçalho `Host` (`127.0.0.1`, `localhost` ou `[::1]`) e retorna `403` para qualquer outro host. Requisições mutáveis (`POST`) também validam `Origin`.
- **Token aleatório obrigatório em todas as rotas**: a cada inicialização é gerado um token de 24 bytes em hexadecimal (`/?token=...`), validado com `crypto.timingSafeEqual` em **todas** as requisições — página HTML, CSS, JS, endpoints `/api/*`, stream SSE (`/api/runs/:id/events`) e imagens PNG. Não usa cookies de sessão.
- **Confirmações obrigatórias no servidor**:
  - `POST /api/runs` recusa (`400`) iniciar sem `criterionConfirmed: true` e `criterion` não vazio (PDF-42).
  - `POST /api/tasks/:id/replay` recusa (`400`) reexecutar sem `confirmed: true` (PDF-43).
- **Botão STOP**: `POST /api/runs/:id/stop` encerra toda a árvore de processos do harness (`taskkill /T /F` no Windows; grupo de processo no Linux/POSIX) e chama a ação MCP `desktop` `{ action: "stop" }` no modo desktop.

---

## Como iniciar o app (Modo aplicativo desktop e modo servidor)

### Modo aplicativo desktop (recomendado — Windows e Linux)

O comando abaixo verifica Node ≥ 20, executa automaticamente `npm ci` e `npm run build` caso faltem ou estejam desatualizados, enriquece o `PATH` com diretórios padrão de Node/harnesses (`nvm`, `fnm`, `volta`, `npm`, `.gemini/bin`, `.claude/bin`, `artifacts/tools`), inicia o servidor local em `127.0.0.1` e abre uma janela dedicada do aplicativo (Edge, Chrome, Brave ou Chromium do Playwright em `--app=` com perfil isolado):

```sh
npm run app
```

Atalhos diretos na raiz do repositório (sem precisar abrir terminal ou saber comandos):

- **Windows:** clique duas vezes em [`EchoFlow.vbs`](../EchoFlow.vbs) (abre sem janela de terminal quando já compilado) ou execute [`EchoFlow.cmd`](../EchoFlow.cmd).
- **Linux:** execute [`./EchoFlow.sh`](../EchoFlow.sh) (ou use o lançador de aplicativos criado por `scripts/install.sh`).

Ao fechar a janela do aplicativo, o servidor local e o perfil temporário da janela são encerrados automaticamente.

### Pré-voo automático e configuração local (`app/env-setup.mjs`)

Ao abrir a Tela 1, o painel **Ambiente** consulta `GET /api/preflight` e exibe o estado real de Node, `dist/`, backend desktop (Win32/Rust ou Ubuntu Wayland PipeWire), Claude Code (`claude`), Antigravity (`agy`), Ollama local (`fast-run`) e Chromium.

- **Instalação com 1 clique:** caso `claude` ou o Chromium do Playwright não estejam presentes, é possível instalá-los localmente em `artifacts/tools` diretamente pelo painel sem alterar o `PATH` global do sistema.
- **Caminhos personalizados:** os caminhos salvos via interface ficam exclusivamente em `artifacts/app-config.json` (ignorado pelo Git).
- **Ollama local (`fast-run`):** quando o Ollama estiver ativo em `http://127.0.0.1:11434`, o seletor de harness habilita a opção **Ollama local (fast-run)** no modo Desktop real.

### Modo servidor apenas (sem abrir janela)

```sh
npm run app:server
# ou diretamente:
node app/desktop.mjs --no-window
node app/server.mjs --port 4330
```

O terminal imprime o endereço completo com o token da sessão:

```text
http://127.0.0.1:4320/?token=<token-aleatorio>
```

Variáveis de ambiente opcionais:

- `ECHOFLOW_APP_PORT`: porta local em `127.0.0.1` (padrão `4320`, ou porta livre automática no `desktop.mjs` se `4320` estiver ocupada).
- `ECHOFLOW_TASKS_DIR`: diretório onde `task.json` salvos são lidos/gravados (padrão `artifacts/tasks`).
- `ECHOFLOW_APP_RUNS_DIR`: diretório onde auditorias de execução ao vivo são gravadas (padrão `artifacts/app-runs`).
- `ECHOFLOW_CLAUDE_BIN` / `ECHOFLOW_AGY_BIN`: sobrescreve o binário do harness.
- `ECHOFLOW_OLLAMA_URL` / `ECHOFLOW_LOCAL_VLM_MODEL`: sobrescreve o endpoint e modelo do Ollama local.

---

## PDF-44 — Instaladores (Windows e Ubuntu)

Os instaladores são **idempotentes** e **nunca alteram automaticamente** arquivos globais de harness (`~/.claude*`, `~/.gemini/config/mcp_config.json`): apenas imprimem os comandos produzidos por `node scripts/harness-config.mjs --desktop`.

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
# Sem confirmação interativa para criar o atalho no Menu Iniciar:
powershell -ExecutionPolicy Bypass -File scripts/install.ps1 -Yes
# Para gerar EchoFlow-App.cmd na raiz em vez do .lnk no Menu Iniciar:
powershell -ExecutionPolicy Bypass -File scripts/install.ps1 -Yes -LocalCmd
```

### Ubuntu (Bash)

```bash
bash scripts/install.sh
# Sem confirmação interativa para criar ~/.local/share/applications/echoflow.desktop:
bash scripts/install.sh --yes
```

Ambos verificam Node.js ≥ 20, executam `npm ci`, `npx playwright install chromium`, `npm run build`, exibem os comandos de configuração dos harnesses e perguntam antes de criar o atalho para o aplicativo (`EchoFlow.vbs` no Menu Iniciar do Windows; `EchoFlow.sh` com ícone [`app/icon.svg`](../app/icon.svg) e `Terminal=false` no Ubuntu, salvo `-Yes` / `--yes`).
