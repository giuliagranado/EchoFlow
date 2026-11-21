# EchoFlow

Servidor MCP local para o projeto EchoFlow (`TypeScript`, transporte `stdio`, ferramenta `diagnostics` e backends experimentais `browser` e `desktop` sob opt-in explícito).

Repositório: https://github.com/giuliagranado/EchoFlow

## Guias principais

- **Instalação e uso (<15 min, Ubuntu e Windows):** [docs/instalacao-e-uso.md](docs/instalacao-e-uso.md)
- **Roteiro de demonstração e entrega:** [docs/roteiro-demonstracao.md](docs/roteiro-demonstracao.md)
- **Memória do projeto no GitHub:** [AGENTS.md](AGENTS.md) e [docs/projeto/README.md](docs/projeto/README.md) (Issues `#10`–`#27`, Milestones 1–4 e [GitHub Project](https://github.com/users/GustavoGeminiano/projects/1))

## Instalar e testar (Ubuntu e Windows)

Instale Node.js 20 ou superior e npm. Na raiz do projeto:

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

Para executar o servidor MCP manualmente (`stdio`, aguarda mensagens em `stdin`):

```sh
npm start
```

Para integrar a um cliente MCP (Codex, Antigravity ou Claude Code), aponte para `node` e para o caminho absoluto de `dist/index.js` gerado por `npm run harness:config` após `npm run build`:

```json
{
  "command": "node",
  "args": ["/caminho/absoluto/EchoFlow/dist/index.js"]
}
```

No Windows, use por exemplo `C:/projetos/EchoFlow/dist/index.js`. Se `node` não estiver no `PATH` do harness, informe o caminho absoluto do executável.

## Estrutura

- `src/server.ts`: construção do servidor e registro das ferramentas (`diagnostics`, opt-in `desktop` e `browser`).
- `src/desktop.ts`: gerenciamento de sessão, limites (5 min / 100 chamadas / 55 s por ação), parada (`stop`) e auditoria `desktop.jsonl`.
- `scripts/desktop/portal.py`: worker Ubuntu Wayland (`xdg-desktop-portal` `RemoteDesktop` + `ScreenCast` + PipeWire, 1 e 2 monitores).
- `scripts/desktop/windows.ps1`: worker Windows (`win32-user32`).
- `src/index.ts`: inicialização do transporte `stdio`; logs somente em `stderr`.
- `test/*.test.mjs` e `e2e/*.test.mjs`: testes unitários, de protocolo MCP e E2E com Chromium.
- `.github/workflows/ci.yml`: CI em `ubuntu-latest` e `windows-latest`.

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

## Controle rápido do desktop e de jogos

`fast:run` executa um planejador no início e quando o fluxo trava. A cada turno, o motor visual recebe a captura atual e escolhe uma ação. O runner usa uma única sessão de desktop, captura JPEG reduzida e mantém teclas ou botões pressionados entre turnos.

```bash
npm run fast:run -- --motor local "Colete madeira no jogo aberto"
npm run fast:run -- --motor cloud "Colete madeira no jogo aberto"
```

- **Local** é o padrão. Inicie o Ollama com um modelo visual instalado e configure a GPU no Ollama. Use `ECHOFLOW_OLLAMA_URL` para mudar o endereço (padrão `http://127.0.0.1:11434`) e `ECHOFLOW_LOCAL_VLM_MODEL` para mudar o modelo (padrão `lfm3-vl`).
- **Nuvem** usa um endpoint compatível com Chat Completions, com entrada de imagem e resposta JSON. Configure `OPENAI_API_KEY`, `ECHOFLOW_CLOUD_BASE_URL` (padrão `https://api.openai.com/v1`) e `ECHOFLOW_CLOUD_MODEL` (padrão `gpt-4.1-mini`). O provedor recebe as capturas do monitor.
- `ECHOFLOW_FAST_MOTOR` define o motor na ausência de `--motor`. `ECHOFLOW_PLANNER_MODEL` permite usar outro modelo do mesmo provedor para o planejamento. O planejador também pode receber uma captura ao replanejar.
- No Ubuntu Wayland, autorize captura e controle no portal. A captura JPEG ou com escala usa Pillow (`python3-pil` no Ubuntu). No Windows, use uma sessão de desktop interativa.
- Use Ctrl+C para interromper. O limite padrão é de 80 decisões em até cinco minutos. Use `--max-steps` para ajustar o número de decisões.

Em chamadas diretas à ferramenta `desktop`, use `format: "jpeg"`, `quality` de 1 a 100, `scale` entre 0 (exclusivo) e 1, e `settleMs: 0` para reduzir o tamanho da captura e pular a espera após a ação. Se a imagem for reduzida, use `coordinateWidth` e `coordinateHeight` para converter pontos às coordenadas nativas do monitor.

## Contexto anterior e licença

A [visão original](docs/visao-original.md) foi preservada como referência histórica.

Licença MIT: [LICENSE](LICENSE).
