# Planejamento e estado do EchoFlow

Memória compartilhada do projeto. O Notion está em transição (provável descontinuação) e fica como fonte de leitura; este arquivo passa a ser a referência. Atualizar no mesmo PR de cada avanço; ver [AGENTS.md](../AGENTS.md). Harnesses alvo: **Claude Code e Antigravity**; Codex é legado.

## Estado atual (20/11/2026)

<!-- ESTADO:START -->
| Área | Ubuntu (Wayland) | Windows 11 |
| --- | --- | --- |
| `diagnostics` por harness (MVP-03) | Antigravity app ✔; Claude Code só health check | Claude Code 2.1.329 ✔; Antigravity CLI 1.5.9 ✔ |
| Ações desktop (MVP-06) | 12/12 ações ✔ (guiado) | worker com `SendInput` + verificação de erro; **sem teste físico de entrada** |
| Coordenadas/escala/monitores (MVP-07) | 20/20 em 1x e 1,25x; duas telas 20/20 cada | DPI per-monitor-v2 + multimonitor; captura em 2 telas ✔; cliques pendentes |
| Captura pós-ação < 1 s (MVP-08) | 40/40 < 1 s (média 253–261 ms) | captura 227–324 ms (só captura) |
| Trajetória/métricas (MVP-09) | ✔ | código comum ao Ubuntu; nenhum `desktop.jsonl` gerado ainda pelo worker Windows real; `metricas.md` já inclui custo do Claude |
| Parada e limites (MVP-10) | ✔ portal revoga sessão | `stop` + liberação de teclas/botões implementados; teste físico pendente |
| Fluxo autônomo — navegador | Codex ✔ (legado) | Claude Code 10/10 ✔; Antigravity 9/10 ✔ |
| Fluxo autônomo — desktop real (MVP-11/12/13) | Codex 10/10 (legado); Claude Code/Antigravity pendentes | pendente |
| Matriz 10× harness × SO (MVP-15) | 0 das combinações alvo (Codex/Ubuntu 10/10 é legado) | 0 |

MVP-15 conta só o desktop real. Das combinações alvo (Claude Code e Antigravity × Ubuntu e Windows), nenhuma foi medida. A única bateria desktop completa é Codex/Ubuntu (legado). Decisões MVP-04 e MVP-05 continuam sem registro formal. Nenhuma revisão independente foi registrada.
<!-- ESTADO:END -->

## Checklist do loop de implementação

Estado de cada item do Notion, atualizado a cada onda. Itens que dependem de pessoas, hardware Ubuntu ou software não instalado terminam como **bloqueado**, nunca como feito.

| ID | Item | Status | Evidência / verificação | Pendência |
| --- | --- | --- | --- | --- |
| MVP-01 | Repositório e estrutura MCP | ✔ feito | `npm test`; CI | acesso da equipe ao repo: verificar com o time |
| MVP-02 | Ambientes Ubuntu e Windows | parcial | `npm run environment`; validacao-sprint-1.md | Windows registrado; ambiente restaurável (VM) pendente |
| MVP-03 | diagnostics nos harnesses | parcial | validacao-sprint-1.md | Claude Code Ubuntu em sessão pendente (máquina do Gustavo) |
| MVP-04 | Divisão harness/executor | proposta com custos medidos (docs/decisoes.md) | arquitetura-mvp.md | aprovação da equipe |
| MVP-05 | Tarefa comum de aceitação | proposta implementada | cenario-aceitacao.md | adoção formal pela equipe |
| MVP-06 | Ações mouse/teclado | ✔ Windows (2 telas) · ✔ Ubuntu | evidence/desktop-windows | — |
| MVP-07 | Coordenadas/escala/monitores | ✔ Windows 100%+150% · ✔ Ubuntu | evidence/desktop-windows | hotplug não testado |
| MVP-08 | Captura pós-ação < 1 s | ✔ | evidence/desktop-windows (42/42 < 1 s) | — |
| MVP-09 | Trajetórias e métricas | ✔ | metricas.md | — |
| MVP-10 | Parada e limites | ✔ (stopVerified nos 2 SOs) | evidence/desktop-windows | liberação de tecla presa durante arraste não exercitada |
| MVP-11 | Fluxo completo Codex | legado | codex-*.md | não priorizado |
| MVP-12 | Fluxo completo Antigravity | parcial: navegador 9/10 (Windows); desktop real pendente (bateria interrompida por uso da máquina) | harness-desktop-autonomous.mjs | bateria desktop Windows; Ubuntu pendente |
| MVP-13 | Fluxo completo Claude Code | ✔ Windows desktop real 10/10 | harness-desktop-autonomous.mjs | bateria desktop Windows; Ubuntu pendente |
| MVP-14 | Incompatibilidades e falhas | em curso | harness-autonomous.md | consolidar após baterias |
| MVP-15 | Matriz 10× harness×SO | 1/4: Claude×Windows 10/10; agy×Windows pendente; Ubuntu × Claude/agy bloqueado (hardware) | metricas.md | Ubuntu × Claude/agy pendente (hardware) |
| MVP-16 | Instalação e uso | ✔ docs/instalacao.md + scripts/install.ps1/.sh; teste < 15 min com outra pessoa pendente | — | teste < 15 min por outra pessoa |
| MVP-17 | Demonstração e entrega | ✔ vídeo reserva gravado (artifacts/, fora do Git); ensaio com a equipe pendente | — | gravação e regulamento do hackathon |
| PDF-03 | Testar 3 concorrentes no teste do Chrome | ✔ pesquisa (docs/pesquisa-concorrentes.md); teste dos 3 concorrentes pendente | — | — |
| PDF-05 | Candidatos de VLM pequeno | ✔ docs/pesquisa-vlm-pequeno.md | — | — |
| PDF-18 | Árvore UI Automation Windows | ✔ `elements` (UIA) com teste físico | — | — |
| PDF-19 | Set-of-marks numerado | ✔ `marks` + `click_mark` com teste físico | — | — |
| PDF-20 | Interface de modelo trocável | ✔ scripts/grounding/providers.mjs (claude/agy/ollama/mock) | — | — |
| PDF-21 | VLM pequeno local | ✔ LFM3-VL-2B local via Ollama na RX 7600 (0,73 s/item) | — | — |
| PDF-22 | ~50 screenshots rotulados | ✔ 50 telas rotuladas (datasets/grounding) | — | — |
| PDF-23 | Comparar modelo grande × pequeno | ✔ Sonnet 50/50, Haiku 47/50, LFM3-VL 50/50, LFM3-Omni 45/50 (docs/grounding.md) | — | — |
| PDF-24 | Decidir executor padrão | ✔ proposta: code→uia→LFM3-VL local (docs/executor.md) | — | — |
| PDF-25 | Formato da Tarefa | ✔ schemas/task.schema.json + docs/tarefa-formato.md | — | — |
| PDF-26 | Gravar trajetória como procedimento | ✔ `task record` | — | — |
| PDF-27 | Compilar procedimento em script | ✔ `task compile` | — | — |
| PDF-28 | Reexecutar sem modelo | ✔ desktop real 10/10 sem modelo (docs/evidence/task-replay-desktop-windows) | — | — |
| PDF-29 | Detectar desvio → fallback do modelo | ✔ trava pré-clique por região: página errada parada antes do 1º clique (0 eventos); fallback testado com harness falso | — | — |
| PDF-30 | Atualizar procedimento após fallback | ✔ atualização do procedimento + history | — | — |
| PDF-31 | Propor/confirmar critério de pronto | ✔ `task criterion` | — | — |
| PDF-32 | 20 tarefas de teste com gabarito | ✔ 20 tarefas + gabarito | — | — |
| PDF-33 | Comparador automático | ✔ scripts/benchmark-compare.mjs | — | — |
| PDF-34 | Escolha de método código/UIA/visão | ✔ roteador code/UIA/visão (32/32 casos) | — | — |
| PDF-35 | Multi-app: CSV → planilha | ✔ Claude Code no Windows: 48 ações, 5 totais por região batem (US$ 1,00) | — | — |
| PDF-36 | Rodar 20 tarefas, taxa de sucesso | ✔ Claude desktop 20/20 (US$ 2,09); agy pendente | — | — |
| PDF-37 | Analisar falhas | template em docs/benchmark.md; sem falhas Claude a analisar | — | — |
| PDF-38 | Telas do app | ✔ docs/app.md | — | — |
| PDF-39 | Framework do app | ✔ Node http + HTML sem build (docs/app.md) | — | — |
| PDF-40 | Protótipo: digitar tarefa e ver o agente | ✔ app/ testado no desktop real: tarefa livre concluída e STOP mata o harness | — | — |
| PDF-41 | Tarefas salvas e reexecução | ✔ tarefas salvas + reexecução | — | — |
| PDF-42 | Confirmação do critério de pronto | ✔ confirmação obrigatória do critério | — | — |
| PDF-43 | Preview antes de alterar arquivos | ✔ preview com passos que alteram conteúdo | — | — |
| PDF-44 | Instalador | ✔ scripts/install.ps1 / install.sh | — | — |
| PDF-45 | Teste com 3 usuários não técnicos | bloqueado: precisa de pessoas | — | — |
| PDF-46 | Benchmark Power BI 6 níveis | ✔ 6 níveis + verificador .pbix, agora com PBIR (docs/powerbi-benchmark.md) | — | — |
| PDF-47 | Verificar resultado de arrastar e soltar | ✔ verificação pela definição do relatório (PBIR ou Report/Layout) | — | — |
| PDF-48 | Rodar benchmark por nível | ✔ Claude Code 6/6 níveis no Power BI 2.159 (US$ 2,68) | — | — |
| PDF-49 | Analisar falhas por nível | ✔ falhas: verificador sem PBIR (corrigido) e limite de 5 h da API (retomado); DAX não verificável no modelo binário | — | — |

## Próximas ações

1. **Power BI L4–L6 com Claude Code** quando o limite de 5 h da API renovar (o L4 foi interrompido no meio; L5 e L6 nem começaram). Depois, repetir com Antigravity, hoje parado por cota.
2. **Integrar PRs abertos:** PR #6 (arraste entre telas Ubuntu) e o PR desta branch; revisão por outro integrante (nenhuma revisão independente registrada até hoje).
3. **Windows físico (MVP-06/07/08/10):** em máquina de teste, exercitar `click`…`drag` em cada monitor, 20 alvos por tela, escala mista e liberação de entradas após `stop` ([windows-desktop.md](windows-desktop.md)).
4. **Fluxo pelo desktop real com Claude Code e Antigravity (MVP-12/13):** Claude Code já cobre desktop e navegador no Windows; falta a mesma bateria com Antigravity no desktop real (hoje só CLI e navegador).
5. **Matriz MVP-15:** 10 rodadas por combinação harness × SO no desktop real. Claude/Windows está coberto (10/10); as baterias de navegador abaixo não contam para ela.
6. **Decisões pendentes:** MVP-04 (modelo por harness, API/local/híbrido, orçamento) e MVP-05 (adoção formal da fixture). Registrar aqui, com quem decidiu.
7. **PR #7** citado no Notion (3583566, autonomia nas duas telas) não existe no GitHub em 20/11; publicar a branch ou corrigir o registro.
8. Instalação guiada < 15 min por SO (MVP-16) e demonstração (MVP-17).

## Histórico de avanços

| Data | Pessoa / IA | O quê | Evidência |
| --- | --- | --- | --- |
| 20/11/2026 | Arthur / Claude Code (Opus 5.5 e Sonnet 5.5) com subagentes | Benchmarks executados no Windows 11: aceitação desktop 10/10 (US$ 1,37), 20 tarefas no desktop 20/20 (US$ 2,09), navegador 10/10 Claude (US$ 0,66) e 9/10 Antigravity; grounding LFM3-VL 50/50 e LFM3-Omni 45/50; multi-app CSV → Calc aprovado (48 ações, US$ 1,00); Power BI L1–L3 aprovados e L4–L6 interrompidos pelo limite de 5 h. Correções: verificador de `.pbix` com PBIR, LF nos fixtures, process group do runner e `win-raise -Once` | branch `docs/claude-agy-windows`; [processo](processo-2026-11-20-windows-claude.md); [Power BI](evidence/powerbi-claude-windows/README.md); [metricas.md](metricas.md) |
| 20/11/2026 | Arthur / Claude Code (Opus 5.5) com subagentes Gemini 4 Hydrogen e Claude Sonnet 5.5 | Auditoria da documentação; migração do planejamento do Notion para este arquivo e `AGENTS.md`; `diagnostics` chamado por Claude Code e Antigravity CLI no Windows; runner autônomo `harness-autonomous.mjs` (Claude Code / agy) com grader por harness; baterias de navegador no Windows; worker Windows com DPI per-monitor-v2, múltiplos monitores, verificação Win32 e liberação de entradas; captura em duas telas validada | branch `docs/claude-agy-windows`; [harness-autonomous.md](harness-autonomous.md); [windows-desktop.md](windows-desktop.md) |
| 20/11/2026 | Gustavo / Codex | Duas telas Ubuntu: 20/20 por tela, arraste entre telas | PR #5 (merge), PR #6 (aberto) |
| 18/11/2026 | Gustavo / Codex (merge: Giulia) | Desktop Ubuntu 1x e 1,25x; worker Windows inicial; bateria Codex desktop 10/10 | PR #4 |
| 12–17/11/2026 | Gustavo / Codex, Antigravity | Scaffold MCP, fixture, preflight, aceitação Codex | PRs #1–#3 |

## Cópia do Notion (somente leitura, extraída em 20/11/2026)

Registro fiel do quadro no momento da migração. Lacunas conhecidas: corpos de MVP-12/13/14/16/17 contêm só o modelo padrão (critério + checklist), sem informação adicional; a fonte "Trello do projeto Macro que Pensa" foi lida só em parte (~3 de 21 mil caracteres); históricos longos de MVP-07/11 resumidos pelo bloco mais recente. Consultar o Notion enquanto existir para esses trechos. Status e "estado atual" abaixo refletem o Notion, não este arquivo; onde divergirem, vale a seção "Estado atual" acima.

Extraído em 2026-11-20 a partir do Notion (página raiz "🧑‍💻 EchoFlow" e quatro bases). Nada foi criado, editado, comentado ou movido no Notion. Sem e-mails, tokens ou credenciais.

**Contagens:** Tarefas 66 (MVP 17 — 10 Em andamento, 7 Backlog; Roadmap 34; Referência original 15) · Sprints 4 · Documentos e decisões 6 · Execuções de teste 17.

**Nota:** o Notion está sendo abandonado; este arquivo é a cópia de referência. Quando a página de Sprint tem dois blocos de "Resumo", o mais recente está indicado.

---

### 1) Sprints

#### Sprint 1 — Viabilidade e ambiente

- **Objetivo:** Preparar repositório, ambientes e conexão mínima dos três harnesses
- **Critério de saída:** Cada harness descobre e chama uma ferramenta de diagnóstico; captura e ação mínima verificadas em Ubuntu e Windows; limitações registradas; alterações commitadas e enviadas ao GitHub, com links e autoria no Notion
- **Status:** Em andamento
- **Último resumo de continuidade:** Resumo atual ("integrado na main"): PRs #2 (merge 310a4ea) e #3 (merge 113fffa) integrados à main, checks Ubuntu/Windows aprovados, sem bypass. Codex Ubuntu: 6 chamadas MCP em modo autônomo headless. Antigravity: diagnostics confirmado no Ubuntu (graphicalSession=wayland). Claude Code 2.1.197: health check Connected.
- **Pendências/bloqueios:** Windows e Codex nativo; controle geral de desktop; repetibilidade; revisão independente; chamada do Claude Code em sessão; acesso de todos ao repositório; versões/monitores/escala; ambientes restauráveis; decisões MVP-04 (divisão harness/executor) e MVP-05 (cenário de aceitação), ainda em revisão. Obs.: o bloco "Resumo para continuidade" desta sprint está desatualizado (diz que mouse/teclado não estão implementados).

#### Sprint 2 — Controle e observação

- **Objetivo:** Implementar ferramentas de desktop e retorno visual
- **Critério de saída:** Ações básicas, screenshots, coordenadas, logs e interrupção funcionando nos dois sistemas; alterações commitadas e enviadas ao GitHub, com links e autoria no Notion
- **Status:** Em andamento
- **Último resumo de continuidade:** Resumo (20/11/2026): controle de duas telas no Ubuntu validado. HDMI-1 1440x900 (0,0) e DP-1 1360x768 (1440,132), escala 1; 20/20 alvos em cada tela, arraste entre telas e bloqueio pós-stop aprovados (756cd96, PR #6). Uma rodada real do modelo nas duas telas: 17 chamadas bem-sucedidas + 1 descoberta recuperada (3583566, PR #7, dependente do #6). Não é medição 9/10. PR #4 MERGED na main (7001bc9).
- **Pendências/bloqueios:** Integrar PR #6 → PR #7 com revisão de outro integrante; escala mista física; hotplug; Windows multimonitor; revisão de outra pessoa; pendências Win32 (liberação de entradas no encerramento forçado e falhas de APIs). Próximo passo registrado: validar escala mista e autonomia do modelo nas duas telas.

#### Sprint 3 — Integração e robustez

- **Objetivo:** Executar tarefas completas pelos três harnesses
- **Critério de saída:** Fluxo comum concluído em cada combinação suportada; formatos de imagem, timeouts e erros tratados; alterações commitadas e enviadas ao GitHub, com links e autoria no Notion
- **Status:** Em andamento
- **Último resumo de continuidade:** Resumo atual ("integrado na main"): PR #2 (310a4ea) e PR #3 (113fffa) integrados à main. Codex: execução autônoma Ubuntu headless com 6 chamadas MCP, critérios conferidos por avaliador independente. Modelo nas duas telas: ver Sprint 2. Não há prova física Codex nativo no Windows.
- **Pendências/bloqueios:** Codex nativo no Windows; controle geral de desktop; repetibilidade; revisão independente; integração PR #6 → PR #7. No banco, MVP-12 (Antigravity), MVP-13 (Claude Code) e MVP-14 (correções) seguem em Backlog.

#### Sprint 4 — Validação e entrega

- **Objetivo:** Medir confiabilidade e preparar demonstração
- **Critério de saída:** Meta proposta: pelo menos 9 sucessos em 10 por combinação; instalação documentada; demonstração e gravação prontas; alterações commitadas e enviadas ao GitHub, com links e autoria no Notion
- **Status:** Em andamento
- **Último resumo de continuidade:** Resumo (18/11/2026): Codex + desktop Ubuntu, monitor único 1440x900 escala 1:1 — 10/10 tentativas independentes, zero falhas/timeouts de abertura (accdf9b; evidências em 972d848, PR #4). Meta ≥9/10 atingida nessa combinação; demonstração separada da amostra. Não inclui o trabalho de 20/11 (duas telas).
- **Pendências/bloqueios:** Outras cinco combinações (3 harnesses × 2 SOs, exceto a já feita); Windows físico; revisão de outra pessoa; resolver pendências Win32; coordenar execuções Antigravity e Claude Code; instalação (MVP-16) e demonstração (MVP-17) em Backlog.

### 2) Tarefas do MVP (17)

Fila operacional. Status e Checkpoint vêm do banco; o estado atual vem da página de cada tarefa ("Em andamento") ou da proposta ("Backlog").

| ID | Sprint | Tarefa | Status | Checkpoint | Prio | Critério de pronto | Estado atual / pendências |
|---|---|---|---|---|---|---|---|
| MVP-01 | 1 | [F0] Criar repositório e estrutura do servidor MCP | Em andamento | F0 | P0 | README, linguagem e configuração inicial registrados; acesso da equipe verificado | Base TypeScript/stdio implementada (servidor MCP, ferramenta diagnostics, teste de integração, CI Ubuntu/Windows); commit 23006df na branch feat/mcp-server-scaffold; npm test passou no Linux. Pendências: revisão independente, validação Windows e nos harnesses, acesso da equipe. Linguagem (README original propunha Python + inferência local) a conciliar na MVP-04. |
| MVP-02 | 1 | [F0] Preparar ambientes Ubuntu e Windows | Em andamento | F0 | P0 | Versões de SO, sessão gráfica Ubuntu, escala e monitores registrados; ambientes restauráveis para testes | Ubuntu 26.04 / Wayland validado (Node 20.18.0); inventário automatizado `npm run environment` (commit 32414b0). Pendências: Windows real, checklist manual, captura e ação mínima, monitores/escala, ambiente restaurável. |
| MVP-03 | 1 | [F0] Validar conexão mínima dos três harnesses | Em andamento | F0 | P0 | Codex, Antigravity e Claude Code descobrem e executam ferramenta de diagnóstico; tabela por SO com evidências e bloqueios | Codex: diagnostics validado no Ubuntu via app-server (sem turno de modelo). Antigravity: diagnostics confirmado no Ubuntu (graphicalSession=wayland, 18/11). Claude Code 2.1.197: health check Connected; chamada em sessão ainda pendente. Pendências: Claude Code em sessão, Windows, revisão independente. |
| MVP-04 | 1 | [F0] Definir divisão entre harness e executor | Backlog | F0 | P0 | Registrar quem planeja, interpreta a imagem e executa; definir API/local/híbrido e orçamento de uso | Status no banco: Backlog. Página traz apenas proposta: harness planeja/interpreta, servidor MCP valida e executa ferramentas, backend desktop específico por SO (docs/arquitetura-mvp.md, docs/retomar-em-outra-maquina.md, commit c76690f). Em aberto: API/local/híbrido, modelo por harness, limites e orçamento. Aguarda revisão da equipe; não é decisão aprovada. Visão 100% offline não é propriedade comprovada. |
| MVP-05 | 1 | [F0] Definir tarefa comum de aceitação | Backlog | F0 | P0 | Entrada, estado inicial, resultado esperado e reset documentados para ambos os sistemas; download validado sem executar instalador | Status no banco: Backlog. Cenário local implementado (861cccb, PR #2): página localhost com entrada fixa 'EchoFlow OK', marcador data-success, reset e download CSV fixo; `npm run fixture` em 127.0.0.1:4317; npm test com 2 testes. Pendentes: validação do formulário em navegador e execução por harness; adoção como cenário principal aguarda revisão. Download original fica para artefato estável multiplataforma. |
| MVP-06 | 2 | [CP1] Implementar ações de mouse e teclado | Em andamento | CP1 | P0 | screenshot, click, double_click, right_click, type, key, scroll, drag e wait exercitados em ambos os sistemas | Ubuntu: 12/12 ações validadas ao vivo (a709713, 18/11) via `npm run acceptance:desktop`; worker Windows scripts/desktop/windows.ps1 conectado (9e4c8c6), npm test 11/11. Pendências: execução física no Windows e revisão independente. (Bloco 'Avanço Ubuntu — implementação iniciada' no topo da página está superado.) |
| MVP-07 | 2 | [CP1] Normalizar coordenadas e escala | Em andamento | CP1 | P0 | 20 cliques conhecidos acertam alvos em cada SO; escala e múltiplos monitores testados e registrados | 20/20 alvos no Ubuntu 1:1 (a709713, 1440x900) e 1.25x (0b1e4a2, 1152x720 lógico). Multimonitor HDMI-1 e DP-1: 20/20 em cada tela, arraste entre telas e bloqueio pós-stop aprovados (756cd96, PR #6 aberto, CI verde). Pendentes: Windows, escala mista física, hotplug, revisão de outra pessoa. |
| MVP-08 | 2 | [CP1] Retornar captura atualizada após ação | Em andamento | CP1 | P0 | Cada ação retorna captura atualizada; medir latência local, usando menos de 1 s como meta inicial | Captura PipeWire após cada ação no Ubuntu; 40/40 ações pós-open abaixo de 1 s (1x: avg 253 ms; 1.25x: avg 261 ms). Captura Win32 CopyFromScreen implementada (9e4c8c6). Pendências: validação física no Windows e revisão. |
| MVP-09 | 2 | [CP1] Registrar trajetórias e métricas | Em andamento | CP1 | P1 | JSON inclui ação, parâmetros, antes/depois, duração, resultado, SO e harness; tabela inclui sucesso, passos, tempo e custo | log desktop.jsonl implementado (aa0284e) e trajetória Ubuntu publicada (a709713); report.json da suíte guiada; `npm run metrics` e docs/metricas.md (9e4c8c6). Pendências na página (última edição 18/11): tabela padrão com custo, validação Windows, revisão independente. Base Execuções de teste tem hoje 17 registros. |
| MVP-10 | 2 | [CP1] Implementar parada e limites de execução | Em andamento | CP1 | P0 | Interrupção testada; ao parar, nenhuma ação nova começa; limites de tempo e passos encerram o loop e registram motivo | Stop com reason/stopReason e limites de passos/tempo; Ubuntu validado (stop e rejeição pós-stop em 1x e 1.25x); correção de concorrência em accdf9b. Pendências: no Windows, liberação de teclas/botões mantidos em encerramento forçado e falhas de APIs Win32 (pendência real, segundo a página); revisão independente. |
| MVP-11 | 3 | [CP2] Integrar fluxo completo no Codex | Em andamento | CP2 | P0 | Tarefa de aceitação concluída com evidências em Ubuntu e Windows | Codex Ubuntu: autonomia headless com 6 chamadas MCP (avaliador independente) e desktop autônomo 10/10 (ver MVP-15). Duas telas (20/11): 1 rodada funcional do modelo com 17 chamadas + 1 descoberta recuperada, em HDMI-1 e DP-1 (3583566, PR #7, dependente do PR #6 / 756cd96). PR #3 integrado à main (113fffa). Pendências: integrar PR #6 → #7 com revisão de outro integrante; Codex nativo Windows; escala mista e repetibilidade dupla; pendências Win32. Não é prova física Windows. |
| MVP-12 | 3 | [CP2] Integrar fluxo completo no Antigravity | Backlog | CP2 | P0 | Tarefa de aceitação concluída com evidências em Ubuntu e Windows | Backlog — sem avanço registrado. |
| MVP-13 | 3 | [CP2] Integrar fluxo completo no Claude Code | Backlog | CP2 | P0 | Tarefa de aceitação concluída com evidências em Ubuntu e Windows | Backlog — sem avanço registrado. |
| MVP-14 | 3 | [CP2] Corrigir incompatibilidades e falhas | Backlog | CP2 | P0 | Diferenças de imagens, timeouts, foco e permissões documentadas; falhas reproduzidas e correções verificadas | Backlog — sem avanço registrado. |
| MVP-15 | 4 | [CP2] Executar matriz de aceitação | Em andamento | CP2 | P0 | 10 execuções por combinação dos 3 harnesses × 2 sistemas; meta de 9/10 em cada; falhas e custos registrados | 1 de 6 combinações concluída: Codex + desktop Ubuntu, monitor único 1440x900 1:1, 10/10 tentativas independentes (accdf9b; evidências em 972d848, PR #4), zero falhas/timeouts de abertura; dez registros em Execuções. Uso agregado da bateria: 2027897 tokens de entrada (1820288 em cache), 3794 de saída; custo monetário indisponível. Pendentes: as outras 5 combinações, Windows físico, revisão de outra pessoa e pendências Win32. |
| MVP-16 | 4 | [CP2] Documentar instalação e uso | Backlog | CP2 | P1 | Outra pessoa instala e conclui teste guiando-se pelo texto em menos de 15 min em cada SO | Backlog — sem avanço registrado. |
| MVP-17 | 4 | [CP2] Preparar demonstração e entrega | Backlog | CP2 | P0 | SO e cenário escolhidos; ensaio completo, vídeo de reserva e limitações documentadas; requisitos do hackathon conferidos | Backlog — sem avanço registrado. |

### 3) Tarefas do Roadmap (34)

Trabalho após validação do MVP. Todas em Backlog. Plano: CP3 grounding e escolha de executor; CP4 gravar/compilar/reexecutar procedimentos; CP5 tarefas multi-app e benchmark de 20 tarefas; CP6 app, tarefas salvas, confirmações e instalação; FINAL benchmark Power BI (separado da aceitação do MVP).

| ID | Tarefa | Área | Prio | Origem |
|---|---|---|---|---|
| PDF-03 | [F0] Testar 3 concorrentes no teste do Chrome | Pesquisa | P0 | PDF fornecido — página 4 |
| PDF-05 | [F0] Listar candidatos de VLM pequeno para o executor | Pesquisa | P1 | PDF fornecido — página 4 |
| PDF-18 | [CP3] Extrair a árvore de UI Automation do Windows | Executor | P0 | PDF fornecido — página 5 |
| PDF-19 | [CP3] Numerar os elementos sobre o screenshot (set-of-marks) | Executor | P0 | PDF fornecido — página 6 |
| PDF-20 | [CP3] Criar a interface de modelo trocável | Executor | P0 | PDF fornecido — página 6 |
| PDF-21 | [CP3] Rodar um VLM pequeno local | Executor | P1 | PDF fornecido — página 6 |
| PDF-22 | [CP3] Montar um conjunto de cerca de 50 screenshots com alvos rotulados | Avaliação | P0 | PDF fornecido — página 6 |
| PDF-23 | [CP3] Comparar modelo grande e modelo pequeno no conjunto | Avaliação | P0 | PDF fornecido — página 6 |
| PDF-24 | [CP3] Decidir o executor padrão | Executor | P0 | PDF fornecido — página 6 |
| PDF-25 | [CP4] Especificar o formato da Tarefa | Tarefa | P0 | PDF fornecido — página 6 |
| PDF-26 | [CP4] Gravar a trajetória de uma execução como procedimento | Tarefa | P0 | PDF fornecido — página 6 |
| PDF-27 | [CP4] Compilar o procedimento em um script reproduzível | Tarefa | P0 | PDF fornecido — página 6 |
| PDF-28 | [CP4] Reexecutar uma tarefa sem modelo | Avaliação | P0 | PDF fornecido — página 6 |
| PDF-29 | [CP4] Detectar desvio e acionar o modelo como fallback | Tarefa | P1 | PDF fornecido — página 7 |
| PDF-30 | [CP4] Atualizar o procedimento depois do fallback | Tarefa | P1 | PDF fornecido — página 7 |
| PDF-31 | [CP4] Propor e confirmar o critério de pronto na primeira execução | Tarefa | P1 | PDF fornecido — página 7 |
| PDF-32 | [CP5] Montar 20 tarefas de teste com resultado esperado | Avaliação | P0 | PDF fornecido — página 7 |
| PDF-33 | [CP5] Criar o comparador automático de resultado contra o gabarito | Avaliação | P0 | PDF fornecido — página 7 |
| PDF-34 | [CP5] Implementar a escolha de método: código, UI Automation ou visão | Executor | P0 | PDF fornecido — página 7 |
| PDF-35 | [CP5] Tarefa multi-app: baixar um CSV e tratá-lo em uma planilha | Tarefa | P0 | PDF fornecido — página 7 |
| PDF-36 | [CP5] Rodar as 20 tarefas e registrar a taxa de sucesso | Avaliação | P0 | PDF fornecido — página 7 |
| PDF-37 | [CP5] Analisar as falhas e priorizar as correções | Avaliação | P1 | PDF fornecido — página 8 |
| PDF-38 | [CP6] Desenhar as telas do app | App | P1 | PDF fornecido — página 8 |
| PDF-39 | [CP6] Escolher o framework do app | App | P0 | PDF fornecido — página 8 |
| PDF-40 | [CP6] Construir o protótipo: digitar a tarefa e ver o agente trabalhar | App | P0 | PDF fornecido — página 8 |
| PDF-41 | [CP6] Criar a tela de tarefas salvas e reexecução | App | P1 | PDF fornecido — página 8 |
| PDF-42 | [CP6] Criar o fluxo de confirmação do critério de pronto | App | P0 | PDF fornecido — página 8 |
| PDF-43 | [CP6] Criar o preview antes de alterar arquivos | App | P1 | PDF fornecido — página 8 |
| PDF-44 | [CP6] Criar o instalador | App | P1 | PDF fornecido — página 8 |
| PDF-45 | [CP6] Testar com 3 usuários não técnicos | App | P0 | PDF fornecido — página 8 |
| PDF-46 | [FINAL] Montar o benchmark do Power BI em 6 níveis | Avaliação | P1 | PDF fornecido — página 9 |
| PDF-47 | [FINAL] Verificar o resultado de arrastar e soltar | Servidor MCP | P0 | PDF fornecido — página 9 |
| PDF-48 | [FINAL] Rodar o benchmark e medir por nível | Avaliação | P0 | PDF fornecido — página 9 |
| PDF-49 | [FINAL] Analisar as falhas por nível e decidir o que melhora | Pesquisa | P1 | PDF fornecido — página 9 |

### 4) Referência original (15)

Cartões do PDF substituídos por adaptações do MVP. Não são uma segunda fila de execução.

- PDF-01 — [F0] Escolher o SO alvo e montar uma VM Windows de teste
- PDF-02 — [F0] Decidir onde rodam os modelos no início
- PDF-04 — [F0] Criar o repositório e a estrutura do servidor MCP
- PDF-06 — [CP1] Criar o esqueleto do servidor MCP com as ações básicas
- PDF-07 — [CP1] Normalizar coordenadas para DPI e múltiplos monitores
- PDF-08 — [CP1] Devolver um screenshot novo após cada ação
- PDF-09 — [CP1] Gravar o log de trajetória em JSON
- PDF-10 — [CP1] Montar o loop simples do agente com planejador via API
- PDF-11 — [CP1] Criar a planilha padrão de métricas
- PDF-12 — [CP1] Rodar o teste Edge baixa o Chrome 10 vezes
- PDF-13 — [CP2] Escrever as instruções de instalação do servidor
- PDF-14 — [CP2] Conectar o servidor ao harness A (ex.: Claude Code)
- PDF-15 — [CP2] Conectar o servidor ao harness B (ex.: Antigravity)
- PDF-16 — [CP2] Corrigir as incompatibilidades entre os harnesses
- PDF-17 — [CP2] Repetir o teste do Chrome nos dois harnesses

### 5) Decisões e documentos (base "Documentos e decisões", 6 linhas + 2 decisões em tarefas)

| Documento | Tipo | Estado | Decisão-chave / conteúdo |
|---|---|---|---|
| Escopo confirmado e equipe | Decisão | Confirmado | Primeiro entregar a extensão para os três harnesses com testes em Ubuntu e Windows; depois grounding, aprendizado e reexecução, fluxo multi-app, app próprio e prova Power BI. Nada implementado na data. Equipe registrada como texto, sem atribuir contas ou tarefas. Em aberto: disponibilidade, responsabilidades, versões, sessão gráfica Ubuntu, orçamento de modelos, plataforma da demonstração. |
| Plano do MVP — sequência de execução | Plano | Proposta (bloco "Decisões confirmadas pela equipe") | Prioridade: extensão de controle do computador integrada a Codex, Antigravity e Claude Code. Testes obrigatórios em Ubuntu e Windows; plataforma da demo não escolhida. 4 sprints por sequência, sem duração fixa. Aprendizado, app e Power BI só após o MVP. Regras: máx. 2 cartões em andamento por pessoa; um responsável; revisor diferente do autor; checkpoint fecha com P0 prontos e medição registrada. Matriz: 60 execuções planejadas (3 harnesses × 2 SOs × 10). |
| Pauta inicial — alinhar o MVP | Pauta | Proposta | Pauta de 30 min: prazo e disponibilidade; frentes servidor/Ubuntu/Windows/integração-avaliação com revisão; cenário comum de aceitação e requisitos do hackathon; seleção da sprint 1. Sem data, convidados ou resultados registrados. |
| Instrução para IA — encerrar sprint no GitHub | Referência | Confirmado | Ao fim de cada sprint: revisar entregas e testes; commitar tudo que é pertinente (sem credenciais ou artefatos locais); push na branch de trabalho, sem force push nem merge automático; registrar no Notion commits/PR, autoria, revisor e testes; marcar concluída só após publicação e critérios cumpridos. |
| Como usar o quadro e revisar entregas | Referência | Referência | Fluxo Backlog → A fazer → Em andamento → Revisão → Pronto; Bloqueado com motivo e quem destrava. Máx. 2 em andamento por pessoa; revisão por outra pessoa; critério verificável antes de sair do Backlog; cartões grandes divididos (> ~3 dias). Reunião semanal de 30 min prevista, não agendada. |
| Fonte — Trello do projeto Macro que Pensa | Referência | Referência | Transcrição do PDF original (49 cartões, todos migrados para Tarefas com página de origem). Decisões posteriores da equipe prevalecem. Leitura parcial nesta extração (ver notas). |

Decisões pendentes que estão em tarefas (não na base de documentos):

- **MVP-04 — Definir divisão entre harness e executor** (Backlog; Tipo Decisão). Proposta: harness planeja e interpreta; servidor MCP valida e executa ferramentas; backend desktop específico por SO (docs/arquitetura-mvp.md, commit c76690f). Em aberto: API/local/híbrido, modelo por harness, limites e orçamento. **Não é decisão aprovada.** Visão 100% offline não é propriedade comprovada.
- **MVP-05 — Definir tarefa comum de aceitação** (Backlog; Tipo Escrita). Cenário local implementado (861cccb, PR #2): página localhost com "EchoFlow OK", marcador data-success, reset e CSV fixo. Adoção como cenário principal **aguarda revisão**. Falta validar o formulário em navegador e a execução pelos harnesses.

### 6) Execuções de teste (17)

Base "Execuções de teste" completa, 17 linhas. Custo em USD vazio em todas as linhas. Tempo soma chamadas do backend, sem intervalos de inferência. "—" = campo vazio no banco.

| # | Execução | Harness | Sistema | Resultado | Passos | Tempo (s) | Data (UTC) | Tarefas | Falha observada / nota | Evidência (repo) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | codex-ubuntu (browser determinístico) | Codex | Ubuntu | Sucesso | 7 | — | 2026-11-18 04:23 | MVP-11 | — | docs/evidence/codex-ubuntu/report.json |
| 2 | desktop-ubuntu-125 (portal 1.25x, 20 alvos) | — | Ubuntu | Sucesso | 42 | — | 2026-11-18 04:25 | MVP-07, MVP-09 | — | docs/evidence/desktop-ubuntu/report-scale-125.json |
| 3 | codex-autonomous-ubuntu (browser autônomo) | Codex | Ubuntu | Sucesso | 6 | — | 2026-11-18 04:25 | MVP-11 | — | docs/evidence/codex-autonomous-ubuntu/report.json |
| 4 | desktop-ubuntu-100 (portal 1:1, 20 alvos) | — | Ubuntu | Sucesso | 42 | — | 2026-11-18 04:25 | MVP-06 a MVP-10 | — | docs/evidence/desktop-ubuntu/report.json |
| 5 | codex-autonomous-blocked (browser autônomo) | Codex | Ubuntu | Falha | 0 | — | 2026-11-18 04:25 | MVP-11 | — | docs/evidence/codex-autonomous-ubuntu/blocked-attempt.json |
| 6 | Codex — desktop autônomo Ubuntu (1 rodada com recuperação) | Codex | Ubuntu | Sucesso | 9 | 68,354 | 2026-11-18 12:31 | MVP-11 | Primeiro open expirou aguardando consentimento; modelo reabriu e recuperou. | docs/evidence/codex-desktop-autonomous-ubuntu/report.json |
| 7 | Codex desktop Ubuntu — repetibilidade 1/10 | Codex | Ubuntu | Sucesso | 9 | 4,722 | 2026-11-18 12:46 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-01/report.json |
| 8 | Codex desktop Ubuntu — repetibilidade 2/10 | Codex | Ubuntu | Sucesso | 7 | 5,716 | 2026-11-18 12:46 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-02/report.json |
| 9 | Codex desktop Ubuntu — repetibilidade 3/10 | Codex | Ubuntu | Sucesso | 7 | 4,247 | 2026-11-18 12:47 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-03/report.json |
| 10 | Codex desktop Ubuntu — repetibilidade 4/10 | Codex | Ubuntu | Sucesso | 9 | 6,857 | 2026-11-18 12:48 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-04/report.json |
| 11 | Codex desktop Ubuntu — repetibilidade 5/10 | Codex | Ubuntu | Sucesso | 9 | 27,337 | 2026-11-18 12:49 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-05/report.json |
| 12 | Codex desktop Ubuntu — repetibilidade 6/10 | Codex | Ubuntu | Sucesso | 7 | 31,216 | 2026-11-18 12:50 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-06/report.json |
| 13 | Codex desktop Ubuntu — repetibilidade 7/10 | Codex | Ubuntu | Sucesso | 9 | 5,476 | 2026-11-18 12:51 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-07/report.json |
| 14 | Codex desktop Ubuntu — repetibilidade 8/10 | Codex | Ubuntu | Sucesso | 9 | 8,183 | 2026-11-18 12:51 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-08/report.json |
| 15 | Codex desktop Ubuntu — repetibilidade 9/10 | Codex | Ubuntu | Sucesso | 8 | 5,440 | 2026-11-18 12:52 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-09/report.json |
| 16 | Codex desktop Ubuntu — repetibilidade 10/10 | Codex | Ubuntu | Sucesso | 9 | 4,103 | 2026-11-18 12:53 | MVP-11, MVP-15 | Nenhuma; 0 opens falhos. | docs/evidence/codex-desktop-repeatability-ubuntu/attempt-10/report.json |
| 17 | Codex — modelo nas duas telas Ubuntu (rodada funcional) | Codex | Ubuntu (duas telas) | Sucesso | 18 | 8,583 | 2026-11-20 19:06 | MVP-11 | 17 chamadas bem-sucedidas; 1 list_monitors antes de open falhou e o modelo recuperou sozinho. | docs/evidence/codex-dual-monitor-autonomous-ubuntu/report.json |

### 7) Equipe e pendências organizacionais

**Equipe (página raiz):**
- Gustavo Geminiano — Ubuntu
- Giulia Granado — Windows
- Arthur Galvão — Windows
- Adriane Costa — Windows
- Responsabilidades: "a combinar". A página "Escopo confirmado e equipe" registra o integrante Ubuntu como "usuário (nome a confirmar)".
- Na base Tarefas, Responsável, Revisor e Feito por estão vazios nas 66 linhas. Contribuições preenchidas só em tarefas com trabalho registrado (quase todas com Gustavo + Codex/Antigravity).

**Pendências organizacionais (consolidadas das páginas raiz, Escopo e Plano):**
- Disponibilidade diária e distribuição do trabalho; responsáveis, revisores e capacidade a definir.
- Acesso de todos os integrantes ao repositório (critério da sprint 1, ainda pendente).
- Revisão independente: nenhuma registrada em nenhuma sprint ou tarefa.
- Versão e sessão gráfica do Ubuntu; versões do Windows.
- Plataforma/sistema e cenário da demonstração; regulamento e critérios oficiais do hackathon.
- Orçamento de modelos; decisão API/local/híbrido (MVP-04).
- Documento "projeto-macro-que-pensa.md", se existir (citado como fonte, sem confirmação de existência).
- Aviso do próprio Notion sobre limite de blocos gratuitos (registrado nas sprints 2 e 3, com gravações aceitas temporariamente). Relevante, pois o Notion está sendo abandonado.

### Notas de leitura (completude)

- Lidos integralmente: base Tarefas (66 linhas, has_more=false), Sprints (4 páginas), Execuções de teste (17 linhas), página raiz, 10 tarefas "Em andamento", MVP-04 e MVP-05, Escopo confirmado e equipe, Pauta inicial, Como usar o quadro, Plano do MVP e Instrução para IA.
- Parcial: "Fonte — Trello do projeto Macro que Pensa" foi lida só nos primeiros ~3.000 de ~21.000 caracteres. Não usei esse documento para nenhuma decisão.
- Histórico longo: em MVP-07 e MVP-11 o estado atual vem do resumo mais recente no topo da página. O restante do histórico não foi lido integralmente.
- Backlog sem corpo de página lido: MVP-12, MVP-13, MVP-14, MVP-16 e MVP-17. Usei título, critério e dependências do banco e do Plano.
- Todas as páginas de Sprint e as tarefas em andamento foram lidas pelo conteúdo completo recuperado via context_retrieve, não pelo texto truncado do fetch.
