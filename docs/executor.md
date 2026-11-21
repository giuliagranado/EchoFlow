# Executor por Método: Código, UI Automation ou Visão (PDF-34)

Este documento descreve o roteador de decisão ([`scripts/executor/route.mjs`](../scripts/executor/route.mjs)), o executor de passo único ([`scripts/executor/act.mjs`](../scripts/executor/act.mjs)) e o avaliador offline ([`scripts/executor/eval-router.mjs`](../scripts/executor/eval-router.mjs)).

Para uma única instrução em pt-BR, o executor escolhe o método **mais barato e determinístico** disponível, na ordem:

1. **`code`** (custo de modelo = 0, sem UI)
2. **`uia`** (custo de modelo = 0, via Windows UI Automation + `click_mark`)
3. **`vision`** (fallback via [`scripts/grounding/providers.mjs`](../scripts/grounding/providers.mjs) + `click`)

---

## 1. Regras de decisão (`chooseMethod`)

A função `chooseMethod({ instruction, elements, capabilities })` retorna `{ method, reason, target, confidence }`.

### 1.1. Caminho `code`
Selecionado quando `capabilities.code !== false` e a instrução representa uma operação pura de dados/arquivo/URL sem contexto de interface gráfica (palavras como `clique`, `botão`, `campo`, `link`, `aba`, `menu`, `ícone`, `janela`, `navegador` bloqueiam o atalho `code`):

- **`download`**: verbo de download (`baixe`, `baixar`, `download`, `faça download`, `salve`, `fetch`, etc.) acompanhado de URL (`<esquema>://...`) e destino opcional (`para <caminho/pasta>`). Retorna `target: { op: 'download', url, path }`. Se o destino parecer uma pasta (termina com `/` ou `\`, `.` ou sem extensão quando a URL tem extensão), o nome do arquivo da URL é anexado ao caminho.
- **`readFile`**: verbo de leitura (`leia`, `ler`, `carregue`, `abra o arquivo`, `extraia do arquivo`) acompanhado de referência de arquivo (entre aspas, após palavras-chave como `arquivo`/`csv`/`json`/`txt`, ou token com extensão). Retorna `target: { op: 'readFile', path }`.

### 1.2. Caminho `uia` (apenas Windows)
Selecionado quando `capabilities.uia !== false` e `elements` (retornado pela ação `elements` da ferramenta MCP `desktop`, conforme [`docs/windows-uia.md`](windows-uia.md)) contém uma correspondência confiável:

1. **Normalização**: `normalizeText` aplica `NFD`, remove diacríticos/acentos, converte para minúsculas e colapsa espaços.
2. **Peso maior para texto entre aspas**: trechos entre `"..."`, `'...'`, `“...”` ou `«...»` recebem prioridade sobre o texto livre da instrução (bônus de `+0,06`, teto `0,92`), evitando ruído de contexto posicional (ex.: `"clique no botão 'Cancelar' no rodapé do diálogo"`).
3. **Dicas de `controlType`**:
   - `botão` / `btn` → `Button`, `SplitButton`
   - `campo` / `caixa de texto` / `input` / `digite` / `preencha` → `Edit`, `ComboBox`
   - `link` / `hiperlink` → `Hyperlink`
   - `caixa de seleção` / `checkbox` / `marque` / `desmarque` → `CheckBox`
   - `botão de opção` / `radio` → `RadioButton`
   - `item de menu` / `menu` → `MenuItem`, `Menu`
   - `aba` / `guia` / `tab` → `TabItem`
   - `lista` / `combo` / `dropdown` → `ComboBox`, `ListItem`
4. **Pontuação por elemento**:
   - Correspondência exata em `name`: `0,85`; inclusão por fronteira de palavra: `0,62..0,76`; sobreposição de tokens (F1 + recall): até `0,67`.
   - `automationId` só é usado como fallback quando não há match em `name` e exige alta correspondência (`>= 0,70`, limitado a `0,72`–`0,75`). Botões só de ícone com `name` e `automationId` vazios recebem `0`.
   - Ajuste de `controlType`: `+0,10` quando bate com a dica esperada; `-0,15` para outro controle interativo; `-0,25` para controle não interativo (`Text`, `Image`, etc.). Sem dica explícita, controles interativos recebem `+0,03`.

### 1.3. Caminho `vision`
Fallback automático sempre que:
- `code` não se aplica e `uia` está desabilitado (`capabilities.uia === false`, SO não Windows ou falha na ação `elements`);
- `elements` está vazio ou nenhum elemento pontua acima do limiar;
- há **ambiguidade** entre múltiplos elementos candidatos (ex.: dois botões `"Salvar"`, fundo + modal).

---

## 2. Limiares de confiança e ambiguidade

| Parâmetro | Valor padrão | Significado |
| --- | --- | --- |
| `UIA_CONFIDENCE_THRESHOLD` | `0.70` | Confiança mínima exigida para escolher `uia` e retornar o `mark` (`id`). |
| `UIA_AMBIGUITY_MARGIN` | `0.12` | Diferença mínima exigida entre o 1º e o 2º melhor candidato quando ambos são competitivos (`best >= 0.50` e `second >= 0.85 * best`). |

Quando a diferença entre o 1º e o 2º candidato é menor que `UIA_AMBIGUITY_MARGIN`, aplica-se penalidade de ambiguidade (`confidence = min(0.50, best - 0.30)`), forçando o fallback para `vision` para que o modelo visual resolva o alvo pela posição/contexto da tela.

---

## 3. Execução (`act`) e limites de segurança

A função `act({ client, instruction, provider, workspaceDir })` retorna `{ method, reason, result, latencyMs }` e **executa no máximo uma única operação ou um único clique** (nunca digita texto nem pressiona teclas).

| Aspecto | Regra / Limite |
| --- | --- |
| Operações `code` permitidas | Apenas `download` e `readFile` (nenhuma execução de shell ou escrita arbitrária). |
| Protocolos de URL (`download`) | Apenas `http:` e `https:` (também validado após redirecionamentos). |
| Confinamento de caminho | `resolveWorkspacePath` bloqueia `..`, caminhos absolutos externos e symlinks que escapem de `workspaceDir`. |
| Limite de tamanho (`download` / `readFile`) | Padrão `DEFAULT_MAX_DOWNLOAD_BYTES = 10 MiB` (configurável via `maxDownloadBytes`), verificado via `Content-Length` e contagem em streaming antes de gravar em disco. |
| Timeout de download | Padrão `DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000` ms. |
| Descoberta UIA (`elements`) | Executada apenas quando `platform === 'win32'`; em erro ou outro SO, é ignorada e o fluxo cai para `vision`. |
| Grounding visual (`vision`) | Grava o último screenshot PNG em diretório temporário, chama `provider.locate({ imagePath, width, height, instruction })`, remove o arquivo temporário em `finally` e chama `desktop` `click` em `(x, y)`. |

### Avaliação offline do roteador

```bash
node scripts/executor/eval-router.mjs
```

Avalia `chooseMethod` sobre o conjunto rotulado [`test/fixtures/router-cases.json`](../test/fixtures/router-cases.json) (32 casos cobrindo `code`, `uia` e casos difíceis de `vision` como rótulos duplicados, ausência de match e botões só de ícone sem `name`).

---

## 4. Relação com o PDF-24 (Decisão do executor padrão)

O roteador deste documento implementa a camada de decisão do executor híbrido (**PDF-34**): o fallback `vision` consome diretamente o provedor padrão definido no **PDF-24** (`scripts/grounding/providers.mjs`), mantendo custo zero nos passos resolvidos por `code` ou `uia`.

**Decisão proposta para o PDF-24** (20/11/2026; a equipe confirma em [decisoes.md](decisoes.md)):
- O planejamento continua com o modelo do harness (Claude Code ou Antigravity).
- Para localizar o alvo de um passo, o executor padrão segue a ordem `code` → `uia` → `vision`.
- Na etapa `vision`, o modelo padrão é o **LFM3-VL-2B local** (`ollama`, modelo `lfm3-vl`). O Claude Haiku fica como fallback quando não há Ollama.

| Método / Provedor (PDF-24) | Acurácia | Latência média | Custo médio / passo (USD) | Papel no executor padrão |
| --- | --- | --- | --- | --- |
| `code` (`download` / `readFile`) | roteamento 9/9 (eval-router) | não medida | `0` | Prioridade 1 (dados, arquivos e URLs sem UI) |
| `uia` (Windows `elements` + `click_mark`) | roteamento 13/13; `click_mark` real validado no teste gated | não medida | `0` | Prioridade 2 (alvos textuais não ambíguos no Windows) |
| `vision` — LFM3-VL-2B local (`lfm3-vl`) | 50/50 no dataset de grounding | 0,73 s | `0` | Prioridade 3 / fallback visual padrão |
| `vision` — Claude Haiku 5.5 | 47/50 | 3,6 s | ≈ 0,002 | Fallback sem GPU/Ollama |
| `vision` — Claude Sonnet 5.5 | 50/50 | 3,3 s | ≈ 0,039 | Referência PDF-23 |

### Uso pelo app

Inicie o app com `ECHOFLOW_VERIFIED_TARGETS=1` para oferecer ao harness a ferramenta
`target_click` durante uma sessão desktop aberta. Ela recebe uma instrução e o ID
do monitor, permite somente localização/clique e devolve a imagem posterior.
A visão usa Ollama por padrão e precisa de um serviço local configurado. Configure
`ECHOFLOW_GROUNDING_PROVIDER` para selecionar outro provedor. Na rota visual a
segunda captura precisa ser idêntica à primeira: animações podem provocar abstenção.
Ainda pode ocorrer mudança de tela entre a última captura e a injeção. O monitor
selecionado não isola o teclado ou o foco de outras janelas da mesma sessão.

No navegador isolado, a ação `verified_steps` aceita de um a cinco passos
`fill` ou `click`, cada um com seletor e pós-condição
`expect: {selector, kind: "text" | "value", equals}`. Uma divergência interrompe
o bloco; observe a página antes de reenviar, pois os passos anteriores já ocorreram.

Para comparar no dataset difícil imagem inteira, recorte ampliado e recorte
com grade, use `node scripts/grounding/compare-regions.mjs datasets/grounding-hard/labels.jsonl ollama`.
Cada linha da saída registra variante, acerto e tempo incluindo localização inicial.

### Blocos de ações no desktop

`ECHOFLOW_DESKTOP_BATCH=1` oferece `desktop_steps` e `target_click` ao runner do
app. `desktop_steps` recebe `monitor`, `beforeSha256` da última observação e
`steps` com até cinco comandos. O bloco exige sessão aberta e mantém os limites
de ações/tempo, screenshots e auditoria por comando do `DesktopSession`.

Cada passo contém `command` (click, double_click, right_click, move, type, key,
scroll ou wait) e `expect`. As condições disponíveis são
`{kind: "frame_changed"}`, `{kind: "frame_unchanged"}` ou
`{kind: "frame_sha256", sha256: "<hash conhecido>"}`. Antes de cada ação, o
executor recaptura o monitor e compara com a última imagem aceita. Ao divergir,
retorna erro, contagens `attempted`/`completed` e a imagem mais recente. Uma ação
pode ter ocorrido mesmo quando a condição posterior falha. Observe antes de
repetir. Mudança de imagem não comprova o resultado semântico da tarefa.

A comparação SHA-256 é estrita sobre os bytes PNG. Animações, relógios ou cursores
piscando podem interromper o bloco. A comparação não elimina a janela entre
captura e entrada, nem isola o foco/teclado global de outro usuário na sessão.
O uso adequado é uma sequência previsível em tela estável com operador disponível.

`target_click` usa `ECHOFLOW_GROUNDING_PROVIDER` (padrão `ollama`),
`ECHOFLOW_GROUNDING_MODEL` (padrão do Ollama `lfm3-vl`) e
`ECHOFLOW_OLLAMA_URL`. O runner encaminha essas opções ao servidor MCP sem
instalar ou iniciar serviços. Os relatórios registram o provedor/modelo configurados.
A indisponibilidade do provedor retorna erro, sem troca automática de modelo pago.

Para tarefas gravadas, o caminho existente `task replay` continua usando as
pré-condições do procedimento. Blocos do desktop reduzem retornos ao harness em
sequências novas previsíveis. O ganho de tempo desta alteração ainda precisa ser
medido. Nenhum teste ou benchmark foi executado nesta continuação, a pedido do
operador.
