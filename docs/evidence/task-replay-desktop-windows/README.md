# Reexecução sem modelo pelo desktop real (PDF-28/29) — Windows 11, 21/11/2026

Tarefa gravada com `task record` a partir de uma rodada aprovada do Claude Code na fixture `/desktop`: 7 passos (`open`, `click`, `type`, `click` ×3, `stop`). A reexecução usa `node scripts/harness-desktop-autonomous.mjs --replay task.json`, com a mesma fixture e o mesmo observador externo das rodadas com modelo, mas **sem modelo** e sem custo.

| Versão | Teste | Resultado |
| --- | --- | --- |
| v1 (só hash 16×16 da tela inteira, limiar 16/256, checado depois de agir) | 11 reexecuções na página certa | 11/11 ([replay-runs-v1.json](replay-runs-v1.json)) |
| v1 | Página errada na frente (`/` em vez de `/desktop`) | **falhou**: executou os 7 passos; 15 cliques/teclas chegaram à página errada |
| v2 (`precondition` 64 px antes de cada clique, limite 18) | Página `/` e página `/bench/07-drag-drop` | parou no passo 3, mas o 1º clique e a digitação passaram (`meanDiff` 8,6 < 18) |
| **v3** (`precondition` **128 px**, limite **12**) | Página `/` e `/bench/07-drag-drop` | **parou no passo 1, 0 eventos na página errada** (`meanDiff=23,76`) ([deviation-v3-precondition.json](deviation-v3-precondition.json)) |
| v3 | 10 reexecuções na página certa | **10/10**, ~290 ms por ação ([replay-runs-v3-precondition.json](replay-runs-v3-precondition.json)) |

Calibração do recorte (`meanDiff` de cinza 24×24, página certa vs. erradas): 64 px → 0–8,4 vs. 8,6–41,5 (sobreposição); **128 px → 0,5–3,0 vs. 23–27,9**; 256 px → 0,3–1 vs. 13,9–20,6. `compile` passou a recusar tarefas desktop, porque o script compilado não tem essa checagem.

Limites: a checagem é por região do alvo. Uma tela diferente mas com o mesmo conteúdo em volta de cada alvo passaria. Medido só nesta fixture, em 100% de escala, no monitor principal.
