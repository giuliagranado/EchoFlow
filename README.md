# EchoFlow


**Automação de desktop híbrida, local e auditável sob controle humano** para **Windows** e **Ubuntu Wayland**, conectando agentes de IA (**Antigravity**, **Claude Code** e **Codex**) a qualquer software via **MCP (Model Context Protocol)**.

- **Página pública (HTTPS, com simulação interativa):** https://giuliagranado.github.io/EchoFlow/
- **Instalador Windows (`.exe`, com Node.js + worker Rust embutidos):** https://github.com/giuliagranado/EchoFlow/releases/download/v0.4.3/EchoFlow-Setup-0.4.3.exe
- **Repositório:** https://github.com/giuliagranado/EchoFlow
- **Release `v0.4.3` (worker Rust + instalador Windows):** https://github.com/giuliagranado/EchoFlow/releases/tag/v0.4.3

---

## O problema

Equipes de operações, logística, financeiro e análise de dados ainda dependem diariamente de softwares desktop legados, planilhas (LibreOffice Calc / Excel) e relatórios (como Power BI). Muitas dessas rotinas **só podem ser feitas pela tela**, porque o sistema não tem API ou a equipe não tem acesso a ela. Hoje existem dois extremos problemáticos para automatizar essas rotinas:

1. **Macros tradicionais por coordenadas fixas (`x, y`):** quebram assim que uma janela muda de posição, monitor ou escala de tela.
2. **Agentes visuais puros sem governança:** enviam capturas inteiras a cada clique (alto custo e latência) e operam o mouse/teclado sem limites claros, sem aviso visual e sem auditoria verificável do resultado.

## A solução (e para quem é)

O **EchoFlow** resolve esse gargalo fornecendo um **servidor MCP local** (`TypeScript`, transporte `stdio`) aliado a um **motor híbrido (reativo + deliberativo)** e backends nativos para **Windows** (worker nativo em Rust DXGI/UIA3 com fallback PowerShell) e **Ubuntu Wayland** (`xdg-desktop-portal` + PipeWire):

- **Rápido quando o alvo é conhecido (camada reativa):** executa operações diretas de arquivo/HTTP (`code`), clica por árvore de acessibilidade no Windows (`elements` / `click_mark` / `target_act`, sem gastar tokens de visão) e repete tarefas gravadas validando pré-condição visual de `128×128 px`.
- **Inteligente quando há dúvida ou mudança de tela (camada deliberativa):** se o roteador (`scripts/executor/route.mjs`) detecta ambiguidade (`< 0.12`) ou baixa confiança (`< 0.70`), escala automaticamente para grounding visual local (ex.: Ollama `LFM3-VL-2B`) ou para o agente conectado via MCP.
- **Controle humano e auditoria:** controle físico desligado por padrão (exige opt-in `ECHOFLOW_DESKTOP=1`), consentimento do sistema no Wayland, aviso visual nas bordas do monitor (DeskLens), limites por sessão (por padrão, `5 min`, `100` chamadas e `55 s` por ação), parada imediata (`stop`) e, com `ECHOFLOW_AUDIT_DIR`, registro das ações em `desktop.jsonl`. O app define essa pasta sozinho. Nos testes de aceitação, o `report.json` guarda o resultado conferido fora do modelo.

**Para quem serve:** equipes de logística, operações e dados que precisam integrar sistemas sem API, além de desenvolvedores e pesquisadores que querem dar controle de desktop seguro e auditável a agentes MCP.

---

## Exemplos reais de uso

Os cenários abaixo têm resultados registrados no repositório. As **69 execuções versionadas** (**65 sucessos** e **4 falhas preservadas**) estão em [docs/metricas.md](docs/metricas.md) e incluem as do item 1. Os itens 2 a 5 têm documentos próprios, indicados em cada um:

1. **Fluxo completo em desktop (formulário + download CSV validado por SHA-256):**
   - Abre sessão com consentimento, digita `EchoFlow OK`, confirma, baixa `echoflow-sample.csv`, confere o hash SHA-256 fora do modelo e reinicia a tela (`10/10` no Ubuntu com Codex, `10/10` no Windows 11 com Claude Code, `9/10` em 2 telas no Ubuntu e `9/10` no Ubuntu com Antigravity).
   ```sh
   # Ubuntu Wayland (1 tela):
   ECHOFLOW_DESKTOP=1 npm run acceptance:desktop:autonomous

   # Windows 11 (Claude Code):
   npm.cmd run acceptance:claude:desktop
   ```
2. **Automação multi-aplicativo (CSV → LibreOffice Calc):** o agente baixou um CSV, importou 200 linhas, errou ao preencher a tabela, corrigiu e salvou a planilha. Foram 48 registros (47 passos e a parada) em 114,5 s, em uma única execução. Um verificador independente confirmou `5/5` totais ([passo a passo](docs/evidence/multiapp-claude-windows/README.md)).
3. **Construção e verificação de Power BI (níveis L1–L6):** `6/6` níveis na verificação cumulativa da **estrutura** PBIR ([docs/powerbi-benchmark.md](docs/powerbi-benchmark.md)). Os valores não são conferidos e, nesta execução, saíram 100 vezes maiores por causa do separador decimal ([limites](docs/evidence/powerbi-claude-windows/README.md#limites)).
4. **Replay resiliente de tarefas gravadas (`npm run task:replay`):** repete fluxos salvos validando recorte visual `128×128 px` e âncoras UIA com autocorreção de 1 passo (`10/10`, zero cliques na tela errada — [docs/tarefa-formato.md](docs/tarefa-formato.md)).
5. **Execução rápida com VLM local ou API (`npm run fast:run`):** loop direto em processo com janela deslizante de imagens (`ImageHistoryBuffer`) e suporte a modelos locais como Ollama `LFM3-VL-2B` (`50/50` no conjunto sintético fácil, mas `26/40` em uma tela real do Calc e `8/40` em uma do Power BI — [docs/grounding.md](docs/grounding.md)).

---

## Guias principais

- **Índice da documentação (guias e registros antigos):** [docs/README.md](docs/README.md)
- **Instalação e uso (<15 min, Ubuntu e Windows):** [docs/instalacao-e-uso.md](docs/instalacao-e-uso.md)
- **Como gastar menos tempo e tokens:** [docs/desempenho.md](docs/desempenho.md)
- **Segurança, limites e como relatar uma falha:** [SECURITY.md](SECURITY.md)
- **Roteiro de demonstração e entrega:** [docs/roteiro-demonstracao.md](docs/roteiro-demonstracao.md)
- **Memória do projeto no GitHub:** [AGENTS.md](AGENTS.md) e [docs/projeto/README.md](docs/projeto/README.md) (Issues `#10`–`#27`, Milestones 1–4 e [GitHub Project](https://github.com/users/GustavoGeminiano/projects/1))

## Como instalar e executar (Ubuntu e Windows)

### Opção rápida no Windows (Instalador `.exe`)

Baixe e execute **[EchoFlow-Setup-0.4.3.exe](https://github.com/giuliagranado/EchoFlow/releases/download/v0.4.3/EchoFlow-Setup-0.4.3.exe)** (`41,6 MB`, SHA-256 `a271e0b3b3f6d15a4fd7a98a3f8623cfd038dc06a25c1165fa14dd6b878e7bad`):
- Já inclui `Node.js`, dependências de produção, o worker nativo Rust (`v0.4.3`), atalho no Menu Iniciar e desinstalador (`Uninstall.exe`).
- Instala em `%LOCALAPPDATA%\Programs\EchoFlow` sem precisar de permissão de administrador nem instalar Node.js antes.

### Instalação manual pelo código-fonte (Ubuntu e Windows)

Pré-requisitos: **Node.js 20+** e **Git**. Na raiz do projeto:

```sh
git clone https://github.com/giuliagranado/EchoFlow.git
cd EchoFlow
npm ci                     # no PowerShell Windows, use npm.cmd ci
npm run build:win-worker   # opcional, só Windows (requer Rust); ou baixe o .exe da Release v0.4.3
npm test                   # roda 142 testes unitários e de protocolo MCP (alguns são pulados conforme o sistema)
npm run diagnose           # testa o handshake MCP real (diagnostics)
npx playwright install chromium
npm run test:browser       # valida 14 testes E2E em navegador isolado
```

> **Dica Windows sem compilar Rust:** baixe `echoflow-win-worker-windows-x64.exe` da [Release v0.4.3](https://github.com/giuliagranado/EchoFlow/releases/tag/v0.4.3) e salve como `dist/echoflow-win-worker.exe` (usado automaticamente, 1,2–25× mais rápido que PowerShell). Sem ele, o fallback `scripts/desktop/windows.ps1` funciona automaticamente.

Para executar o servidor MCP manualmente (`stdio`, aguarda mensagens em `stdin`):

```sh
npm start
```

Para abrir a fixture de teste local (`http://127.0.0.1:4317`):

```sh
npm run fixture
```

Para integrar a um cliente MCP (**Codex**, **Antigravity** ou **Claude Code**), gere a configuração com `npm run build && npm run harness:config -- --desktop` (sem `--desktop`, ela libera só `diagnostics`). Ela fica assim:

```json
{
  "command": "node",
  "args": ["/caminho/absoluto/EchoFlow/dist/index.js"],
  "env": {
    "ECHOFLOW_DESKTOP": "1",
    "ECHOFLOW_AUDIT_DIR": "/caminho/absoluto/EchoFlow/artifacts/audit"
  }
}
```

No Windows, use por exemplo `C:/projetos/EchoFlow/dist/index.js`. Se `node` não estiver no `PATH` do harness, informe o caminho absoluto do executável. Sem `ECHOFLOW_DESKTOP=1`, apenas a ferramenta somente leitura `diagnostics` fica ativa. Sem `ECHOFLOW_AUDIT_DIR`, o servidor não grava o registro. A pasta guarda capturas da tela e o texto digitado: confira tudo antes de compartilhar ([SECURITY.md](SECURITY.md)).

## Novidades da v0.4.3

- **Gravação de tarefas:** o REC transforma demonstrações em tarefas adaptativas e exclui os controles do próprio EchoFlow dos passos aprendidos.
- **Arquivos de referência:** anexe documentos para orientar o planejamento e a execução.

## Correção da v0.3.4

- **Parar no Windows:** o `stop` podia abrir um menu de clique direito no programa embaixo do ponteiro. Agora só solta o botão direito se ele estiver pressionado. A correção está no `.exe` desde a v0.3.4 e no worker em PowerShell. **O `.exe` da v0.3.3 tem esse problema:** se você usa esse arquivo, troque pelo novo.
- **App com Antigravity:** o app mostrava 0 passos e ficava sem auditoria quando o `agy` já tinha um MCP `echoflow`. Nos perfis `eco` e `balanced`, a captura ao vivo não aparecia, e o prompt impedia o agente de abrir as capturas salvas pelo `agy`. Os três problemas foram corrigidos durante um [teste real no Power BI](docs/evidence/powerbi-neon-app-windows/README.md): 8 de 8 etapas concluídas em 11 execuções, com as 3 falhas mantidas.
- **Registro de auditoria:** usar a mesma pasta em várias sessões, mesmo ao mesmo tempo, não apaga mais as capturas. `npm run harness:config -- --desktop` já inclui `ECHOFLOW_AUDIT_DIR`.
- **Tempo e tokens (opcional):** `npm run audit:report` mostra para onde foi o tempo de uma execução gravada, `harness:config` aceita `--profile`, e há um [guia](docs/desempenho.md). O funcionamento padrão e as métricas publicadas não mudam.
- **Segurança:** novo [`SECURITY.md`](SECURITY.md). No GitHub Actions, as ações estão fixadas em commits, e só a etapa que publica a release pode escrever no repositório.
- **Documentação:** novo [índice](docs/README.md), avisos nos registros antigos e correções conferidas com o código e as evidências.

## Novidades da v0.3.3

Mudam a interface do site e do app e a documentação dela. No servidor MCP e no worker Rust, muda apenas o número da versão.

- **Site:** o cursor da logo desenha uma rota pela página conforme a rolagem, e cada tipo de conteúdo tem a sua entrada. No desktop, quando cabe na tela, a seção **Como decide** fica fixa enquanto três exemplos mostram `code`, `uia` e `vision`. Eles também podem ser clicados em qualquer tela. No replay, dá para clicar na captura para pausar e arrastar a linha do tempo. Com movimento reduzido, a rota e as entradas não aparecem, e o conteúdo continua completo.
- **Tema claro no site e no app:** o botão de sol e lua troca para branco e verde, e o navegador guarda a escolha. O tema escuro com azul continua como padrão.
- **Correções:** no celular, a tabela de rotinas não fica mais espremida, e a de comparação mostra os rótulos certos. Uma execução nova não mostra mais o aviso ou a borda vermelha da parada anterior.
- **Documentação:** [`DESIGN.md`](DESIGN.md) descreve as novas regras de movimento e os temas, e [`docs/app.md`](docs/app.md) explica o botão de tema.

## Novidades da v0.3.2

Reúne a nova interface e o trabalho do time feito depois da v0.3.1. No worker Rust, muda apenas o número da versão.

- **Site:** abre com a reprodução de uma execução real (CSV → LibreOffice Calc), feita a partir do log e de recortes das capturas originais. Ela inclui o erro do agente, a correção e a conferência do resultado. A simulação com o botão de parar fica na seção Controle. O efeito de clique só aparece em cliques registrados no log, e a linha mostra quanto falta para o próximo momento. As 69 execuções podem ser percorridas com as setas do teclado.
- **App local:** três seções (Nova tarefa, Ao vivo e Tarefas salvas), exemplos prontos e opções técnicas recolhidas. O botão **Parar** aparece no topo de todas as telas durante a execução. Se o pedido para parar falhar, o botão e o `Esc` continuam funcionando. Em **Ao vivo**, a lista acompanha os passos, agora com nomes em português. No fim, o app mostra o que aconteceu, pede para conferir o resultado e permite salvar a tarefa.
- **Logo:** um cursor cuja cauda vira uma rota, legível em 16 px e em uma só cor.
- **Windows:** o servidor MCP mostra uma borda azul (DeskLens) na tela durante a sessão. Defina `ECHOFLOW_OVERLAY=0` para desativá-la. O teste de aceitação no desktop também pode ser feito no modo interativo, e há evidência do [Antigravity IDE](docs/evidence/antigravity-desktop-windows/README.md).
- **Documentação:** [`docs/app.md`](docs/app.md) e [`DESIGN.md`](DESIGN.md) descrevem a interface atual. Os limites do teste com Power BI estão registrados.

## Novidades da v0.3.1

- **Design system unificado (`site/` e `app/`, ver [`DESIGN.md`](DESIGN.md)):** paleta dark ink (`#0b0d11` / `#11141a`), hairline rules de 1 px, tipografia **Archivo** + **JetBrains Mono**, acento único azul (`#3d7bff`) e vermelho semântico para parada/falha.
- **App local (`npm run app`) redesenhado:** mesmo sistema visual e logo monocromático do site; DeskLens de 2 px sem sobrepor navegação ou marca; tela "Ao vivo" com mapa de rota `code`/`uia`/`vision` (estações clicáveis, contadores de passos, tempo, linhas e erros) e trilho vertical nos passos; atalho `Esc` para parada imediata; layout responsivo corrigido em mobile (`390 px`) e correção de `[hidden]` sobrescrito na barra de salvar tarefa.
- **Site público (`site/`):** atualizado para a versão `v0.3.1` e publicado na raiz do GitHub Pages.

## Novidades da v0.3.0

- **Site público novo** ([`site/`](site/), publicado no GitHub Pages): estático e sem build, com demonstração interativa do cenário de aceitação (roteador `code`/`uia`/`vision`, trilha `desktop.jsonl`, limites e `stop`), simulador dos limiares do roteador (0,70 / 0,12), matriz das 69 execuções versionadas gerada de [docs/metricas.md](docs/metricas.md) e comparação Rust × PowerShell.
- **Nova identidade visual (substituída na v0.3.1)**, compartilhada por site, app e apresentação: paleta "eco iridescente" (ciano → pervinca → magenta sobre violeta-tinta) e logo SVG novo ([`site/assets/logo.svg`](site/assets/logo.svg)): o cursor do agente com dois ecos dentro de uma moldura DeskLens.
- **App local (`npm run app`)**: mesma paleta, fonte e logo; a borda DeskLens acende na janela do app enquanto uma execução no desktop está ativa e pisca em vermelho no `stop`; indicador deslizante entre as telas e correção da imagem quebrada na captura ao vivo antes da primeira captura.
- O worker Rust não mudou; a release apenas o republica com a nova versão.

## Novidades da v0.2.0

- **Perfis de execução** `ECHOFLOW_PROFILE` / `--profile eco|balanced|max` ([`src/profiles.ts`](src/profiles.ts)): `eco` prioriza UI Automation e só devolve imagem quando pedida (JPEG 1024), `balanced` usa JPEG 1280 (melhor acerto por token na varredura de grounding), `max` mantém PNG nativo para apps visuais densos. Opções por chamada e `ECHOFLOW_CAPTURE_*` têm precedência.
- **Captura enxuta:** `format`/`quality`/`maxWidth`/`scale`, `includeImage: false` e `crop` nativo (zoom 1:1 em pixels da última captura, com `cropNative`).
- **`npm run fast:run`** ([`scripts/fast-run.mjs`](scripts/fast-run.mjs)): `DesktopSession` em processo, guiado por VLM local (Ollama), OpenAI-compatível ou Anthropic, com janela deslizante de imagens (`ImageHistoryBuffer`, 4 imagens no `balanced`) estável para cache de prompt.
- **`target_act`** (`ECHOFLOW_EXECUTOR=1`): executor híbrido que acha o alvo por UI Automation (`elements` + `click_mark`, sem tokens de visão) e só recorre ao grounding visual quando falha.
- **Host ACP quente do Antigravity:** um único processo `agy` ACP, sem precisar editar `mcp_config.json` global.
- **Replay resiliente** (`npm run task:replay`): pré-condições de tela, âncoras UIA gravadas pelo `click_mark` e autocorreção de um passo (UIA, depois grounding local) antes do fallback completo.
- **Worker Windows nativo em Rust** ([docs/windows-desktop.md](docs/windows-desktop.md#worker-nativo-em-rust-v020)): `npm run build:win-worker` gera `dist/echoflow-win-worker.exe` (DXGI + UIA3), 1,2–25× mais rápido que o PowerShell e usado automaticamente quando presente (`ECHOFLOW_WINDOWS_WORKER=auto|rust|ps1`), com fallback para `windows.ps1`.

## Estrutura

- `src/server.ts`: construção do servidor e registro das ferramentas (`diagnostics`, opt-in `desktop` e `browser`).
- `src/desktop.ts`: gerenciamento de sessão, limites (5 min / 100 chamadas / 55 s por ação), parada (`stop`) e auditoria `desktop.jsonl`.
- `src/profiles.ts`: perfis de execução `eco`, `balanced` e `max`.
- `scripts/executor/route.mjs` e `scripts/executor/act.mjs`: motor de decisão híbrido (`code` / `uia` / `vision`) com pontuação e detecção de ambiguidade.
- `scripts/task.mjs`: gravação de tarefas, pré-condições visuais (`128×128 px`), replay e autocorreção.
- `scripts/desktop/portal.py`: worker Ubuntu Wayland (`xdg-desktop-portal` `RemoteDesktop` + `ScreenCast` + PipeWire, 1 e 2 monitores).
- `native/win-worker/`: worker Windows nativo em Rust (`echoflow-win-worker.exe`, mesmo protocolo do `windows.ps1`).
- `scripts/desktop/windows.ps1`: worker Windows PowerShell (`win32-user32`), fallback quando o binário Rust não existe.
- `src/index.ts`: inicialização do transporte `stdio`; logs somente em `stderr`.
- `test/*.test.mjs` e `e2e/*.test.mjs`: testes unitários, de protocolo MCP e E2E com Chromium.
- `.github/workflows/ci.yml`: CI em `ubuntu-latest` e `windows-latest` (no Windows também `cargo test` e o worker Rust); `.github/workflows/release.yml`: tags `v*` publicam `echoflow-win-worker-windows-x64.exe` + `SHA256SUMS.txt`.

O SDK oficial v1 foi fixado como base de compatibilidade do protocolo `2025-11-25`; migração para v2 deve ser avaliada antes de exigir capacidades novas. Referência: https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.x

## Fluxo de contribuição

A gestão e continuidade do projeto ocorrem exclusivamente no GitHub ([AGENTS.md](AGENTS.md), [docs/projeto/README.md](docs/projeto/README.md) e [docs/projeto/sprints.md](docs/projeto/sprints.md)). Trabalhe em branches/PRs, execute `npm run check`, `npm test` e `npm run test:browser`, registre evidências na Issue correspondente e solicite revisão de outro integrante antes de marcar uma entrega como `Pronto`. Nunca versione credenciais ou capturas pessoais (`artifacts/`).

## Diagnóstico e cenário de aceitação

- Execute `npm run diagnose` para testar o protocolo com o cliente SDK. Consulte [as evidências da sprint 1](docs/validacao-sprint-1.md) e [o guia de retomada](docs/retomar-em-outra-maquina.md).
- Use `npm run environment` para inventário e `npm run harness:config` para gerar os caminhos locais de configuração.
- Execute `npm run fixture` e abra `http://127.0.0.1:4317`. Consulte [o cenário e seu reset](docs/cenario-aceitacao.md) e [a arquitetura MVP](docs/arquitetura-mvp.md).

## Fluxo pelo Codex, Antigravity e Claude Code

- **Codex (`browser`):** [CP2: execução e evidências](docs/codex-acceptance.md) (`npm run acceptance:codex`) e [execução autônoma em navegador](docs/codex-autonomous.md) (`npm run acceptance:autonomous`).
- **Controle nativo do desktop (`ECHOFLOW_DESKTOP=1`):**
  - Ubuntu monitor único (guiado e autônomo): [guia Ubuntu desktop](docs/ubuntu-desktop.md) e [Codex desktop autônomo](docs/codex-desktop-autonomous.md).
  - Ubuntu duas telas: [guia multi-monitor Ubuntu](docs/ubuntu-multimonitor.md) e [Codex autônomo em duas telas](docs/codex-dual-monitor-autonomous.md).
  - Antigravity / observador interativo: [aceitação desktop no Antigravity](docs/antigravity-desktop.md) (`npm run acceptance:desktop:harness`).
- **Métricas consolidadas:** [tabela de métricas](docs/metricas.md) (`npm run metrics`) e [revisão técnica do desktop](docs/revisao-desktop.md).

## Contexto anterior e licença

A [visão original](docs/visao-original.md) foi preservada como referência histórica.

Licença MIT: [LICENSE](LICENSE).
