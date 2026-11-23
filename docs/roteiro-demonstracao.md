# Roteiro de Demonstração e Entrega (MVP-17)

Documento de referência (`MVP-17`) para a submissão online (**vídeo de até 3 minutos**, conforme [Regulamento · Hack Brasil 2026](https://hackbrasil.com/regulamento)) e para a apresentação ao vivo (5–7 minutos), incluindo checklist oficial do hackathon, resumo das métricas reais auditadas e transparência de limitações conhecidas.

---

## 1. Escolha de cenário e ambiente principal para demonstração

- **Ambiente principal (Ubuntu Wayland):** **Ubuntu 26.04 LTS (GNOME 50.1 / Wayland)** com `xdg-desktop-portal` + PipeWire, Node.js `v20.18.0`, usando **Codex CLI (`codex exec`)** (10/10 em 1 tela; 9/10 em 2 telas) ou **Antigravity CLI (`agy`)** (9/10 em 1 tela) e a fixture local `EchoFlow` (`http://127.0.0.1:<porta>/desktop`).
- **Ambiente alternativo validado (Windows 11):** **Windows 11** (`v0.2.0`: worker nativo Rust DXGI/UIA3 com fallback automático para `scripts/desktop/windows.ps1` `win32-user32` + UI Automation `elements`/`marks`/`click_mark`) com **Claude Code** (10/10 desktop e benchmark 20/20) ou **Antigravity CLI** (9/10 navegador; desktop real pendente). Veja [windows-desktop.md](windows-desktop.md) e [windows-uia.md](windows-uia.md).
- **Cenário ao vivo:** Execução autônoma em **2 monitores físicos** (`HDMI-1` `1440×900` e `DP-1` `1360×768`) ou **1 monitor** (alternativa rápida caso o tempo de apresentação seja curto), na qual o modelo controla o desktop real exclusivamente via ferramenta MCP `desktop` (sem acesso a shell, arquivos ou DOM):
  1. Solicita consentimento explícito ao usuário (`action="open"`) — demonstrando **segurança e controle humano**.
  2. Em cada tela separadamente: foca o campo, digita `EchoFlow OK`, confirma, baixa `echoflow-sample.csv` (ou `sample-0.csv` / `sample-1.csv`) e reseta o formulário.
  3. Encerra a sessão (`action="stop"`), liberando imediatamente o controle e gravando auditoria completa (`desktop.jsonl`, capturas numeradas e `report.json`).

---

## 2. Roteiro da demonstração ao vivo (5–7 minutos)

### Minuto 0:00 – 1:00 | Problema e Arquitetura MCP (`v0.2.0`)
- Apresentar a divisão **Harness (modelo visual) ↔ Servidor MCP EchoFlow (`src/server.ts`, `src/desktop.ts`) ↔ Backends nativos (`portal.py` / worker Rust Windows com fallback `windows.ps1`)**.
- Destacar os recursos da `v0.2.0`: perfis `eco`/`balanced`/`max`, `target_act` híbrido, host ACP aquecido, `fast:run` e replay resiliente com âncoras UIA e *self-healing*.
- Destacar o princípio de segurança:
  - Opt-in explícito (`ECHOFLOW_DESKTOP=1`); sem ele apenas `diagnostics` fica disponível.
  - No Wayland, consentimento obrigatório via portal do sistema (`RemoteDesktop` + `ScreenCast`), limites de sessão (5 min / 100 chamadas / 55 s por ação) e botão/comando imediato `stop`.

### Minuto 1:00 – 2:00 | Verificação rápida e métricas
- Mostrar no terminal que os testes automatizados passam (`130/130` unitários + `12/12` E2E browser na `v0.2.0`) e as métricas vêm de logs auditados:
  ```sh
  npm test
  npm run metrics
  ```
- Mostrar rapidamente [docs/metricas.md](metricas.md): **69 execuções versionadas** (**65 sucessos** e **4 falhas preservadas**) em `docs/evidence/`, incluindo **10/10** (1 tela) e **9/10** (2 telas) no Ubuntu com Codex, **9/10** (1 tela) no Ubuntu com Antigravity, e no Windows 11 **10/10** (desktop) e **10/10** (navegador) com Claude Code além de **9/10** (navegador) com Antigravity CLI.

### Minuto 2:00 – 5:00 | Execução autônoma ao vivo no desktop
- Disparar o runner autônomo (escolher **1 tela** se precisar concluir em <90 s, ou **2 telas** se houver folga de tempo):
  ```sh
  # Ubuntu — Opção A (1 tela, ~60–90 s com consentimento):
  npm run acceptance:desktop:autonomous

  # Ubuntu — Opção B (2 telas, ~90–140 s com consentimento):
  ECHOFLOW_DUAL_MONITOR=1 npm run acceptance:desktop:autonomous

  # Windows 11 — Opção C (Claude Code desktop ou App próprio):
  npm.cmd run acceptance:claude:desktop
  # ou abrir a interface local do app:
  npm.cmd run app
  ```
- Quando surgir o diálogo do Ubuntu: selecionar a(s) tela(s), marcar **Permitir interação remota**, clicar em **Compartilhar** e **soltar mouse e teclado**.
- Comentar ao vivo os eventos exibidos no terminal (`open`, `click`, `type`, `select_monitor`, `stop`) enquanto a fixture muda na tela.

### Minuto 5:00 – 6:30 | Prova independente e auditoria (`report.json` + `desktop.jsonl`)
- Mostrar a saída final do avaliador externo (`scripts/grade-desktop-autonomous.mjs` / `scripts/grade-dual-desktop-autonomous.mjs`):
  - `success: true`, `onlyDesktopTools: true` (nenhum shell/DOM),
  - confirmação `SUCESSO: EchoFlow OK`, download com hash SHA-256 exato (`id,name\n1,EchoFlow\n`), reset observado e janelas mantidas em seus monitores.

### Plano B em caso de falha ou lentidão ao vivo
- Se o diálogo expirar (45 s) ou a rede/API do modelo oscilar, **não improvisar cliques manuais na fixture**: acionar o vídeo de reserva pré-gravado e exibir o `report.json` e `desktop.jsonl` versionados em [evidências de 2 telas](evidence/codex-dual-monitor-repeatability-ubuntu/README.md).

---

## 3. Roteiro do vídeo de submissão online (≤ 3 minutos) e vídeo de reserva

Pelo **Item 7.2** do [Regulamento · Hack Brasil 2026](https://hackbrasil.com/regulamento), a submissão online exige um **vídeo de até 3 minutos**, acessível **sem login** (em português ou inglês), mostrando o produto funcionando. Como os jurados não são obrigados a instalar o software (Item 7.4), o vídeo deve cobrir os 4 critérios de avaliação (execução técnica, implementação técnica, impacto e comunicação):

- **`0:00 – 0:25` | Problema e impacto na trilha:** por que automação visual/desktop falha hoje (frágil, opaca, sem controle humano) e qual dor o EchoFlow resolve.
- **`0:25 – 0:55` | Arquitetura MCP (`v0.2.0`) e segurança:** Harness (`Codex`/`Antigravity`/`Claude Code`) ↔ Servidor MCP EchoFlow ↔ Backends nativos (`portal.py` Wayland / worker Rust Windows com fallback `windows.ps1`), opt-in `ECHOFLOW_DESKTOP=1`, consentimento explícito e parada `stop`.
- **`0:55 – 2:15` | Produto funcionando ao vivo (sem cortes enganosos):** execução autônoma real na fixture sintética (`EchoFlow OK`, download CSV exato, `Reiniciar`, `stop`) + saída do avaliador independente (`report.json` com `success: true` e `desktop.jsonl`).
- **`2:15 – 2:55` | Escala, provas reais e confiabilidade:** mostrar rapidamente [docs/metricas.md](metricas.md) (`69` execuções auditadas em Ubuntu e Windows, `3/6` desktop ≥ 9/10), App próprio, replay v3 com *self-healing* (`10/10`), multi-app CSV → Calc e Power BI L1–L6 PBIR (`6/6`).
- **`2:55 – 3:00` | Encerramento:** repositório público (`MIT`), link da demo e resumo do impacto.

### Checklist de gravação (vídeo de submissão ≤ 3 min e backup offline)
- [ ] **Duração rígida ≤ 3 min** (para a submissão online no Hack Brasil) e **link público sem login** testado em aba anônima.
- [ ] **Privacidade limpa (Item 6.9):** fechar abas pessoais, mensageiros e notificações; usar apenas dados sintéticos (nunca expor dados pessoais reais de terceiros).
- [ ] **Resolução legível:** gravar em `1440×900` ou `1920×1080` (`1080p`), fonte do terminal ≥ 14 pt para leitura dos logs MCP.
- [ ] **Sequência completa sem edição enganosa de resultado:**
  1. Mostrar `git status` limpo e `npm test` passando.
  2. Iniciar o runner escolhido (`acceptance:desktop:autonomous` no Ubuntu ou `acceptance:claude:desktop` / `app` no Windows).
  3. Mostrar consentimento (quando Wayland), mãos fora do mouse/teclado e conclusão na fixture até `stop`.
  4. Exibir o `report.json` final com `success: true` e todos os critérios `true`.
- [ ] **Reprodução offline testada:** conferir áudio/vídeo em reprodutor local para uso como backup na final presencial.

---

## 4. Métricas esperadas e evidências auditadas

Resumo consolidado a partir de `npm run metrics` ([docs/metricas.md](metricas.md)):

| Bateria / Evidência | Plataforma / Harness | Resultado | Latência média MCP pós-`open` | Observações registradas |
| --- | --- | --- | ---: | --- |
| Suíte guiada `1x` e `1.25x` (`desktop-acceptance`) | Ubuntu Wayland (`HDMI-1`) | **20/20 alvos** em ambas | `253 ms` (`1x`) / `261 ms` (`1.25x`) | 40/40 ações pós-`open` < 1 s; escala `1.25` restaurada ao fim |
| Suíte guiada multi-monitor (`desktop-multimonitor-acceptance`) | Ubuntu Wayland (`HDMI-1` + `DP-1`) | **20/20 alvos por tela** + arraste entre telas | `~250 ms` | Bloqueio pós-`stop` validado ([evidências](evidence/ubuntu-multimonitor/README.md)) |
| Repetibilidade autônoma — 1 tela | Ubuntu Wayland + Codex CLI | **10/10 sucessos** | `234–266 ms` | Meta ≥ 9/10 atingida ([detalhes](evidence/codex-desktop-repeatability-ubuntu/README.md)) |
| Repetibilidade autônoma — 2 telas | Ubuntu Wayland + Codex CLI | **9/10 sucessos** | `207–352 ms` | Tentativa 10 falhou por `HDMI-1` encoberta (preservada); 158 MCP OK / 11 erros ([detalhes](evidence/codex-dual-monitor-repeatability-ubuntu/README.md)) |
| Repetibilidade autônoma — 1 tela | Ubuntu Wayland + Antigravity CLI (`agy`) | **9/10 sucessos** | `247–269 ms` | Tentativa 5 falhou por `empty conversation id` (preservada); meta ≥ 9/10 atingida ([detalhes](evidence/agy-desktop-ubuntu/README.md)) |
| Fluxo navegador (`playwright-browser`) | Ubuntu + Codex (`app-server` e `exec`) | Aprovado | `137–253 ms` | Bloqueio pré-`auth` preservado separado ([evidência](codex-autonomous.md)) |
| Suíte guiada Windows 11 (`100%` e `150%`, 2 telas) | Windows 11 (`win32-user32`) | **20/20 alvos por tela** | `299–300 ms` | Captura física `per-monitor-v2` em monitor 0 (1x) e monitor 1 (1,5x) |
| Repetibilidade autônoma desktop Windows 11 | Windows 11 + Claude Code (`claude-sonnet-5-5`) | **10/10 sucessos** | `298–311 ms` | Custo total US\$ 1,37 (10 rodadas independentes via `win32-user32`) |
| Repetibilidade navegador isolado Windows 11 | Windows 11 + Claude Code (`claude-sonnet-5-5`) | **10/10 sucessos** | `107–123 ms` | Custo total US$ 0,66 (`playwright-browser`) |
| Repetibilidade navegador isolado Windows 11 | Windows 11 + Antigravity CLI (`gemini-3.8-flash-low`) | **9/10 sucessos** | `90–112 ms` | Tentativa 8 falha preservada; meta ≥ 9/10 atingida |

Provas complementares integradas no Windows 11 ([PR #31](https://github.com/giuliagranado/EchoFlow/pull/31)/[#32](https://github.com/giuliagranado/EchoFlow/pull/32) e [PR #34](https://github.com/giuliagranado/EchoFlow/pull/34)): benchmark de 20 tarefas desktop **20/20** ([benchmark.md](benchmark.md)), multi-app CSV → LibreOffice Calc com 48 ações e 5 totais conferidos ([multiapp.md](multiapp.md)), Power BI **L1–L6** com verificador PBIR (**6/6** cumulativo, 13/13 checks PBIR, [powerbi-benchmark.md](powerbi-benchmark.md)), replay v3 com precondição de crop 128 px (**10/10**, zero cliques na tela errada, [evidência](evidence/task-replay-desktop-windows)) e grounding local via Ollama `LFM3-VL-2B` **50/50** em `0,73 s/item` + conjunto `grounding-hard` de 60 itens e avaliação ao vivo **25/25** ([grounding.md](grounding.md)).

---

## 5. Limitações conhecidas e transparência técnica

1. **Matriz de aceitação em andamento (`MVP-15`):** **3/6 combinações desktop** atingiram ≥ 9/10 (**Codex + Ubuntu** 10/10 em 1 tela e 9/10 em 2 telas; **Claude Code + Windows 11** 10/10; **Antigravity + Ubuntu** 9/10 no [PR #37](https://github.com/giuliagranado/EchoFlow/pull/37)) e **Antigravity + Windows** atingiu 9/10 no navegador; seguem pendentes no desktop real **Antigravity + Windows**, **Claude Code + Ubuntu** e **Codex + Windows** (Codex mantido ativo no escopo do MVP, não legado).
2. **Validação física no Windows em duas máquinas (`v0.2.0`):** além das baterias no Windows 11 (Arthur Galvão), a máquina Windows de Giulia Granado (`win32 x64`, Node `v24.18.0`, `v0.2.0` `2cf97e6`) validou `npm.cmd test` (**130/130**, incluindo `test/windows-desktop.ps1` e fallback automático quando o binário Rust não está compilado localmente), `npm.cmd run test:browser` (**12/12**) e captura/UIA ao vivo (`test/windows-worker.test.mjs`, `2/2` em PowerShell interativo); GDI `CopyFromScreen` exige sessão de usuário interativa (falha em sandboxes isolados) e UAC elevado segue fora de escopo.
3. **Pendências técnicas preservadas:** escala mista física em 2 telas no Ubuntu e AT-SPI no Ubuntu (UIA `elements`/`marks`/`click_mark` é exclusivo do Windows na `v0.2.0`). Power BI L4–L6 foi concluído e validado no Windows 11 ([PR #34](https://github.com/giuliagranado/EchoFlow/pull/34)).
4. **Escopo controlado pela fixture:** janelas encobertas no Ubuntu não são trazidas à frente automaticamente; no Windows há suporte auxiliar via `scripts/desktop/win-raise.ps1 -Once`.
5. **Governança e entregas:** **9 de 17 issues fechadas** (`#10`, `#11`, `#13`, `#14`, `#15`, `#17`–`#20`), **Milestone 2 fechado** e decisões `MVP-04`/`MVP-05` aprovadas pela equipe em [decisoes.md](decisoes.md) ([PR #38](https://github.com/giuliagranado/EchoFlow/pull/38)); restam conferência do regulamento do hackathon, ensaio cronometrado, gravação do vídeo de reserva e conclusão das 3 combinações desktop restantes da matriz.

---

## 6. Checklist oficial de entrega — Hack Brasil 2026

Baseado no **[Regulamento · Hack Brasil 2026](https://hackbrasil.com/regulamento)** (última atualização: `18/11/2026`, horários em Brasília UTC-3):

### Cronograma e regras críticas
- **Prazo de submissão online:** **30/11/2026 às 23h59** pelo painel do time em `hackbrasil.com` (vale o último commit no GitHub até esse horário — Item 7.1).
- **⚠️ CONGELAMENTO DO REPOSITÓRIO (Item 8.4):** entre **30/11 às 23h59** e o início da **final presencial (12/12 em São Paulo)**, **NÃO fazer nenhum commit** no repositório `giuliagranado/EchoFlow` (commits no período congelado podem levar à **desclassificação**). Nesse intervalo, apenas slides, roteiro, ensaios e manter a demo no ar sem alterar código.
- **Pós-submissão:** anúncio dos finalistas em **02/12** (top 5 por trilha com mínimo de `20/40` pts) → confirmação de presença até **04/12 às 23h59** → final presencial em **12/12 (São Paulo)** (todos os integrantes devem comparecer).

### Critérios de avaliação (Item 9.1 — 4 critérios com mesmo peso, 0 a 10 cada)
1. **Execução técnica** *(1º desempate)*: produto funciona e está completo.
2. **Implementação técnica**: arquitetura, qualidade do código e uso de tecnologias/APIs.
3. **Impacto do projeto** *(2º desempate)*: efeito sobre o problema e o público da trilha escolhida.
4. **Qualidade da comunicação**: vídeo de ≤ 3 min (fase online) e apresentação ao júri (final).

### Checklist de submissão (Item 7.2)
- [x] **Time elegível (Item 4.1):** 4 integrantes (Gustavo, Giulia, Arthur e Adriane — limite 1 a 4).
- [x] **Repositório público com licença aberta (Itens 6.6 e 6.7):** `https://github.com/giuliagranado/EchoFlow` com licença `MIT` (`LICENSE`); **manter público pelo menos até 15/12/2026**.
- [x] **Dados sintéticos nas demos (Item 6.9):** fixture sintética sem dados pessoais reais de terceiros (`artifacts/` no `.gitignore`).
- [ ] **Trilha escolhida (Item 5):** confirmar oficialmente qual das 7 trilhas do Hack Brasil o time selecionou no painel.
- [ ] **Texto de submissão:** nome, frase de apresentação e descrição do projeto revisados e alinhados à trilha.
- [ ] **Link da demo funcionando (Itens 7.2 e 7.3):** definir e testar o link público que ficará no ar durante toda a avaliação (lembrando que jurados não são obrigados a instalar — Item 7.4).
- [ ] **Vídeo de até 3 minutos sem login (Item 7.2):** gravado conforme Seção 3, testado em aba anônima e validado offline.
- [ ] **Submissão enviada + aceite do Regulamento até 30/11 às 23h59** e aviso à equipe sobre o **congelamento de commits** até 12/12.
