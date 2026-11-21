# Formato de Tarefa e Reexecução Determinística (CP4)

Especificação do formato de tarefa executável do EchoFlow e do fluxo de gravação, compilação, reexecução sem modelo, detecção de desvio com fallback e atualização automática do procedimento (itens **PDF-25** a **PDF-31** do roadmap).

O schema formal em JSON Schema está em [schemas/task.schema.json](../schemas/task.schema.json).

## Estrutura da Tarefa (`task.json`) — PDF-25

Uma tarefa é um objeto JSON com os seguintes campos obrigatórios na raiz:

| Campo | Tipo | Descrição |
| --- | --- | --- |
| `version` | `string` | Versão do formato (ex.: `"1.0"`). |
| `name` | `string` | Identificador curto da tarefa (ex.: `"confirmar-e-baixar-csv"`). |
| `goal` | `string` | Objetivo da tarefa em linguagem natural. |
| `tool` | `"browser" \| "desktop"` | Ferramenta MCP alvo usada pelos passos. |
| `start` | `object` | Contexto inicial: `fixturePath`, `fixtureUrl`, `urlPath`, `platform` ou `notes` sobre o aplicativo/estado inicial. |
| `steps` | `array` | Lista ordenada de passos `{ args, expect }`. |
| `done` | `object` | Critério de conclusão `{ criterion, check, confirmed?, confirmedAt? }`. |
| `history` | `array` | Histórico de gravações, confirmações de critério e atualizações pós-fallback. |

### Passos (`steps[]`)

Cada passo contém:

- **`args`**: objeto com os argumentos exatos aceitos pela ferramenta MCP (`browser` ou `desktop`), sempre incluindo `action`.
- **`expect`**: estado esperado logo após a execução do passo:
  - **Modo `browser`**: subconjunto dos campos observados retornados pela ferramenta `browser`: `value`, `result`, `success`, `url` (com normalização de porta em endereços loopback `127.0.0.1`/`localhost`) e, quando aplicável, `download` (`{ bytes, sha256 }`).
  - **Modo `desktop`**: impressão digital visual da captura PNG retornada após a ação:
    - `hash`: *average hash* em escala de cinza `16×16` (256 bits em hexadecimal de 64 caracteres), calculado diretamente sobre os pixels do PNG via `node:zlib` sem dependências externas.
    - `threshold`: distância de Hamming máxima permitida entre o hash observado e o esperado (padrão `16` bits em 256).
    - Para ações de encerramento (`stop`, `close`), que não retornam imagem, usa-se `{ "ok": true }`.
- **`precondition`** (somente `desktop`, passos com ponto: `click`, `double_click`, `right_click`, `move`, `scroll` e `drag` com `x`/`y`): verificação **antes** de enviar o passo, para não agir numa tela errada. Gravada a partir da captura anterior ao passo (`before` do registro de auditoria ou o `after` do passo anterior):
  - `x`, `y`: ponto alvo; `size` (`64`): lado em pixels do recorte centrado em `(x, y)`, limitado à imagem; `grid` (`24`): lado da grade de média por área em escala de cinza; `gray`: base64 dos `24×24` bytes.
  - `maxMeanDiff` (`18`): diferença absoluta média máxima (0–255) entre o recorte gravado e o da última captura devolvida pelo MCP. Se maior, o passo **não é enviado** e o replay para com `target region at (x,y) differs from recording: meanDiff=…` (aciona `--fallback`, se pedido).
  - `type`/`key` não têm coordenadas: só rodam se o passo com ponto anterior passou na sua precondição (o replay para na primeira falha).
  - O `expect.hash` global continua como sinal secundário, após o passo.

### Critério de pronto (`done`) — PDF-31

- **`criterion`**: descrição legível para humanos do estado final esperado.
- **`check`**: verificação automática aplicada ao final da execução:
  - `browser`: `{ "type": "browser_state", "expect": { ... } }`
  - `desktop`: `{ "type": "desktop_hash", "hash": "<64-hex>", "threshold": 16 }`
- **`confirmed`** / **`confirmedAt`**: marcação opcional registrada após confirmação interativa (`criterion task.json`) ou automática (`--yes`).

### Exemplo (`browser`)

```json
{
  "version": "1.0",
  "name": "confirmar-echoflow-ok",
  "goal": "Confirmar EchoFlow OK, baixar CSV e reiniciar",
  "tool": "browser",
  "start": {
    "fixturePath": "fixtures/acceptance/index.html",
    "urlPath": "/",
    "notes": "Browser fixture"
  },
  "steps": [
    {
      "args": { "action": "open" },
      "expect": { "url": "http://127.0.0.1/", "value": "", "result": "Aguardando confirmação", "success": "false" }
    },
    {
      "args": { "action": "fill", "selector": "#message", "text": "EchoFlow OK" },
      "expect": { "url": "http://127.0.0.1/", "value": "EchoFlow OK", "result": "Aguardando confirmação", "success": "false" }
    }
  ],
  "done": {
    "criterion": "Final browser state at http://127.0.0.1/: success="true", result="SUCESSO: EchoFlow OK", value="EchoFlow OK"",
    "check": {
      "type": "browser_state",
      "expect": { "url": "http://127.0.0.1/", "value": "EchoFlow OK", "result": "SUCESSO: EchoFlow OK", "success": "true" }
    },
    "confirmed": true,
    "confirmedAt": "2026-11-20T20:00:00.000Z"
  },
  "history": [
    { "timestamp": "2026-11-20T20:00:00.000Z", "event": "recorded", "tool": "browser", "stepsCount": 2 }
  ]
}
```

## CLI `scripts/task.mjs`

A CLI `scripts/task.mjs` implementa todo o ciclo de vida do CP4:

1. **Gravar trajetória como procedimento (PDF-26)**:
   ```sh
   node scripts/task.mjs record <audit-dir> --tool browser|desktop --goal "Objetivo" -o task.json
   ```
   Lê `browser.jsonl` ou `desktop.jsonl` (e os `.png` referenciados em `desktop.jsonl`) e gera `task.json`.

2. **Propor e confirmar critério de pronto (PDF-31)**:
   ```sh
   node scripts/task.mjs criterion task.json          # pergunta y/n no stdin
   node scripts/task.mjs criterion task.json --yes    # confirma sem interação
   ```
   Deriva `done.criterion` e `done.check` a partir do estado final observado em `steps` e grava em `task.json` após confirmação.

3. **Compilar procedimento em script reproduzível (PDF-27)**:
   ```sh
   node scripts/task.mjs compile task.json -o replay.mjs
   ```
   Gera um módulo ES autônomo (`replay.mjs`) que usa `Client` e `StdioClientTransport` de `@modelcontextprotocol/sdk` contra `dist/index.js` e valida cada `expect` e `done.check`.

4. **Reexecutar sem modelo, detectar desvio e acionar fallback (PDF-28, PDF-29, PDF-30)**:
   ```sh
   node scripts/task.mjs replay task.json
   node scripts/task.mjs replay task.json --fallback claude|agy
   node scripts/task.mjs replay task.json --allow-unverified
   ```
   - Tarefas `desktop` antigas, com passos de ponto sem `precondition`, são **recusadas** (erro com o motivo); use `--allow-unverified` para reexecutar mesmo assim, sem a proteção contra tela errada. Re-gravar a tarefa é o caminho recomendado. O `compile` aceita só tarefas `browser` e recusa tarefas `desktop`, porque o script compilado não teria a checagem de `precondition`. Tarefas desktop são reexecutadas com `task replay`.
   - Sem `--fallback`: executa passo a passo sem modelo; ao primeiro `expect` ou `done.check` que falhar, reporta o desvio e encerra com código `1`.
   - Com `--fallback claude|agy`: ao detectar desvio no passo `k`, aciona a CLI do harness (mesmo padrão de configuração de `scripts/harness-autonomous.mjs`, via `withAgyEntry` e `agyConfigPath` para `agy`, ou `--mcp-config` para `claude`), instruindo o modelo a atingir `done.criterion`. Em seguida lê os passos gravados no log de auditoria do fallback, substitui a cauda falha (`steps.slice(k)`) pelos novos passos, registra uma entrada em `history` e salva o `task.json` atualizado.
