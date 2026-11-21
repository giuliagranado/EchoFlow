# EchoFlow

Servidor MCP local (stdio, TypeScript) que dá a harnesses de IA — **Claude Code** e **Antigravity** — controle observável do computador: capturar a tela, agir com mouse e teclado e devolver uma captura nova após cada ação. Codex foi usado nas primeiras validações e é mantido apenas como legado.

Planejamento, sprints, tarefas e estado atual: [docs/planejamento.md](docs/planejamento.md). Instruções para agentes: [AGENTS.md](AGENTS.md).

## Estado atual

<!-- STATUS:START -->
| Capacidade | Ubuntu (Wayland) | Windows 11 |
| --- | --- | --- |
| `diagnostics` chamado pelo harness | Antigravity app ✔ · Claude Code: só health check | Claude Code ✔ · Antigravity CLI ✔ |
| `desktop`: captura + mouse/teclado | ✔ 20/20 alvos em 1x e 1,25x; duas telas 20/20 cada | ✔ 20/20 alvos em 100% e 150% (duas telas) |
| UI Automation + set-of-marks (`elements`, `click_mark`) | — (AT-SPI pendente) | ✔ |
| Modelo executa a aceitação pelo desktop real | Codex 10/10 (legado) | Claude Code **10/10** · Antigravity pendente |
| Benchmark de 20 tarefas pelo desktop real | — | Claude Code **20/20** |
| Multi-app (CSV → planilha no Calc) | — | Claude Code ✔ 48 ações, 5 totais conferem ([multiapp](docs/multiapp.md)) |
| Benchmark Power BI em 6 níveis | — | Claude Code L1–L3 ✔ (L4–L6 pendentes por cota da API) ([Power BI](docs/powerbi-benchmark.md)) |
| Power BI Desktop, 6 níveis (PDF-46..48) | — | Claude Code **6/6** |
| Reexecução gravada sem modelo, com trava pré-clique | — | **10/10**; tela errada parada antes do 1º clique |
| Grounding local (sem API) | — | LFM3-VL-2B 50/50 em 0,73 s ([grounding](docs/grounding.md)) |
<!-- STATUS:END -->

Nenhum resultado vale para combinação não testada. Detalhes e evidências: [métricas](docs/metricas.md).

## Instalar e testar

Node.js 20+ e npm. Na raiz:

```sh
npm ci
npm test          # build + testes de contrato (Ubuntu e Windows no CI)
npm run diagnose  # handshake MCP pelo cliente SDK (não conta como teste de harness)
```

`npm start` aguarda mensagens MCP em stdin; não é um chat.

## Conectar ao Claude Code ou Antigravity

```sh
npm run build
npm run harness:config              # só diagnostics
npm run harness:config -- --desktop # inclui ECHOFLOW_DESKTOP=1 (controle real)
```

O script imprime o JSON da entrada `echoflow` (stdout) e os comandos prontos (stderr) com os caminhos absolutos desta máquina:

```sh
claude mcp add --scope local --transport stdio echoflow [-e ECHOFLOW_DESKTOP=1] -- <node> <EchoFlow>/dist/index.js
agy mcp add [-e ECHOFLOW_DESKTOP=1] echoflow <node> <EchoFlow>/dist/index.js
```

O `agy` grava em `~/.gemini/config/mcp_config.json`, o mesmo arquivo do app Antigravity. Peça ao modelo para chamar `diagnostics` para confirmar; health check não basta. Guia completo: [retomar em outra máquina](docs/retomar-em-outra-maquina.md).

## Ferramentas MCP

| Ferramenta | Ativação | O que faz |
| --- | --- | --- |
| `diagnostics` | sempre | Runtime, plataforma e capacidades; não controla nada |
| `desktop` | `ECHOFLOW_DESKTOP=1` | `open`, `screenshot`, `move`, `click`, `double_click`, `right_click`, `type`, `key`, `scroll`, `drag`, `wait`, `list_monitors`, `select_monitor`, `stop`/`close`. Coordenadas em pixels da captura do monitor selecionado. Limites: 5 min / 100 chamadas por sessão, 55 s por chamada. `ECHOFLOW_AUDIT_DIR` grava trajetória `desktop.jsonl` + capturas |
| `browser` | `ECHOFLOW_BROWSER=1` | Chromium isolado (Playwright) só para a fixture local; não é entrada do SO |

Backends: Ubuntu Wayland via XDG Desktop Portal (RemoteDesktop + ScreenCast, com consentimento) — [guia](docs/ubuntu-desktop.md), [duas telas](docs/ubuntu-multimonitor.md); Windows via Win32 (`scripts/desktop/windows.ps1`) — [guia](docs/windows-desktop.md).

## Comandos

| Comando | Uso |
| --- | --- |
| `npm run environment` | Inventário do SO/Node (sem dados pessoais) |
| `npm run fixture` | Fixture de aceitação em http://127.0.0.1:4317 ([cenário](docs/cenario-aceitacao.md)) |
| `npm run test:browser` | Fluxo da fixture no Chromium |
| `npm run acceptance:claude` / `acceptance:agy` | Modelo do Claude Code / Antigravity executa a fixture pela ferramenta `browser`, com avaliação independente ([detalhes](docs/harness-autonomous.md)) |
| `npm run desktop:session` | Sessão interativa do `desktop` (JSON por linha) |
| `npm run acceptance:desktop` | Suíte guiada de 20 alvos no desktop real (Ubuntu) |
| `npm run acceptance:claude:desktop` / `acceptance:agy:desktop` (`:repeat` = 10×) | Modelo do harness executa a aceitação pelo **desktop real** |
| `npm run benchmark:claude:desktop` / `benchmark:agy:desktop` | 20 tarefas variadas com gabarito ([benchmark](docs/benchmark.md)) |
| `npm run task:record` / `task:compile` / `task:replay` / `task:criterion` | Gravar, compilar e reexecutar tarefas sem modelo, com fallback ([formato](docs/tarefa-formato.md)) |
| `npm run grounding:eval -- --provider ollama --model lfm3-vl` | Avaliação de grounding ([grounding](docs/grounding.md)) |
| `npm run powerbi:claude` / `multiapp:claude` | Benchmark Power BI em 6 níveis / CSV → planilha |
| `npm run app` | App próprio: digitar a tarefa e ver o agente trabalhar ([app](docs/app.md)) |
| `npm run metrics` | Regenera [docs/metricas.md](docs/metricas.md) a partir de `docs/evidence/` |
| `acceptance:codex`, `acceptance:autonomous`, `acceptance:desktop:autonomous`, `acceptance:desktop:repeat` | Runners Codex (legado) |

## Estrutura

- `src/server.ts` registra as ferramentas; `src/index.ts` inicia o stdio (logs só em stderr).
- `src/desktop.ts` sessão desktop: validação, serialização, limites, `stop`, auditoria; delega ao worker do SO em `scripts/desktop/` (`portal.py`, `windows.ps1`).
- `src/browser.ts` ferramenta `browser` da fixture.
- `scripts/` runners de aceitação, graders independentes, métricas; `fixtures/acceptance/` páginas e CSV da fixture.
- `test/` contratos com workers simulados; `e2e/` navegador; `docs/evidence/` evidências publicáveis.

SDK MCP oficial v1 (protocolo 2025-11-25); avaliar a v2 antes de exigir capacidades novas.

## Documentação

[Planejamento](docs/planejamento.md) · [Processo da sessão de 20/11](docs/processo-2026-11-20-windows-claude.md) · [Arquitetura](docs/arquitetura-mvp.md) · [Cenário de aceitação](docs/cenario-aceitacao.md) · [Validação sprint 1](docs/validacao-sprint-1.md) · [Retomar em outra máquina](docs/retomar-em-outra-maquina.md) · [Ubuntu desktop](docs/ubuntu-desktop.md) · [Ubuntu duas telas](docs/ubuntu-multimonitor.md) · [Windows desktop](docs/windows-desktop.md) · [Claude Code/Antigravity autônomos](docs/harness-autonomous.md) · [Métricas](docs/metricas.md) · [Instalação](docs/instalacao.md) · [Decisões](docs/decisoes.md) · [UIA](docs/windows-uia.md) · [Executor](docs/executor.md) · [Grounding](docs/grounding.md) · [Tarefas](docs/tarefa-formato.md) · [Benchmark](docs/benchmark.md) · [Power BI](docs/powerbi-benchmark.md) · [Multi-app](docs/multiapp.md) · [App](docs/app.md) · Pesquisa: [concorrentes](docs/pesquisa-concorrentes.md), [VLM pequeno](docs/pesquisa-vlm-pequeno.md) · [Revisão desktop](docs/revisao-desktop.md) · [Visão original](docs/visao-original.md) (histórica) · Codex (legado): [CP2](docs/codex-acceptance.md), [autônomo](docs/codex-autonomous.md), [desktop autônomo](docs/codex-desktop-autonomous.md)

## Contribuição

Trabalhar em branches e PRs, revisão por outra pessoa. Ao concluir uma sprint: revisar o diff, rodar os testes, comitar e fazer push; registrar commit/PR, autoria e resultados em `docs/planejamento.md`. Sem credenciais, capturas pessoais ou arquivos gerados no Git.

A [visão original](docs/visao-original.md) (IA 100% local, stack Python) é referência histórica; ainda precisa ser conciliada com a decisão MVP-04.

Repositório: https://github.com/giuliagranado/EchoFlow · Licença MIT: [LICENSE](LICENSE).
