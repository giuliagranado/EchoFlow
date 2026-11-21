# Power BI Desktop — benchmark de 6 níveis com Claude Code (Windows 11)

Execução de 20/11/2026, 20:50–20:53 (America/Sao_Paulo), no desktop real do Windows 11.

| Campo | Valor |
| --- | --- |
| Harness | Claude Code 2.1.329 |
| Modelo | `claude-sonnet-5-5` |
| Power BI Desktop | 2.159.1206.0 (pacote Microsoft Store `Microsoft.MicrosoftPowerBIDesktop`) |
| Runner | `node scripts/powerbi/run.mjs --harness claude --level all` |
| Pasta bruta | `artifacts/powerbi-claude-1795218612/` (ignorada pelo Git) |
| Custo total | US$ 1,3345 |

## Resultado por nível

| Nível | Objetivo | Exit | Passos | Custo (US$) | Verificação |
| --- | --- | ---: | ---: | ---: | --- |
| L1 | Carregar `vendas.csv` e salvar `.pbix` | 0 | 28 | 0,5081 | **pass** (reverificado) |
| L2 | `clusteredColumnChart` com `regiao` no eixo e `valor` nos valores (PDF-47) | 0 | 17 | 0,3262 | **pass** (reverificado) |
| L3 | `slicer` de `produto` com `Notebook` selecionado | 0 | 16 | 0,3018 | **pass** (reverificado) |
| L4 | Medida DAX `Ticket Medio` em um Cartão | 0 | 27 | 0,4914 | **pass** (21/11, rodada de retomada) |
| L5 | Filtro de página + ordenação decrescente por `valor` | 0 | 20 | 0,3843 | **pass** (21/11) |
| L6 | Renomear página para `Resumo Vendas` e salvar | 0 | 25 | 0,4746 | **pass** (21/11) |

**Resultado: 6/6 níveis.** A retomada de 21/11 (00:36–00:38, America/Sao_Paulo) abriu no Power BI uma cópia do `.pbix` do L3 e rodou `run.mjs --level 4,5,6` (US$ 1,3503). O `.pbix` final do L6 passa nos seis níveis de forma cumulativa ([final-l6-all-levels-verify.json](final-l6-all-levels-verify.json)). Custo total do benchmark: US$ 2,68. Primeira tentativa de L4 (20/11): parada pelo limite de 5 h da API, mantida no registro.

O `.pbix` de L1–L3 foi salvo de verdade pelo modelo; os três arquivos existem e são válidos.

## Por que a primeira verificação deu 0/6

O Power BI 2.159 grava o relatório em **PBIR** dentro do `.pbix`
(`Report/definition/pages/<id>/page.json` e `visuals/<id>/visual.json`), e não mais em
`Report/Layout` (JSON UTF-16 com `sections`/`visualContainers`). O verificador só conhecia o
formato antigo e reprovava os três arquivos com `Invalid .pbix: missing Report/Layout entry`.

`scripts/powerbi/verify.mjs` passou a ler os dois formatos (`reportFormat: "legacy-layout" | "pbir"`)
e a saída de cada `.pbix` foi reavaliada offline, sem reexecutar o modelo:

```powershell
node scripts/powerbi/verify.mjs --pbix artifacts\powerbi-claude-1795218612\level-3\vendas-l3.pbix --level 1,2,3 --slicer-value Notebook
```

- `level-1-verify.json` … `level-6-verify.json`: saída do verificador para cada arquivo; `summary-l4-l6.json`: passos e custo da retomada.
- `summary.json`: custo, passos, duração e verificação original + reverificação por nível (caminhos absolutos trocados por `<repo>`).

## Limites

- A rodada de 20/11 parou no meio do L4 por limite de 5 h da API (`rateLimitType: five_hour`); a retomada de 21/11 partiu do arquivo do L3, não de uma sessão contínua L1→L6.
- Nada aqui vale para outra versão do Power BI, outro idioma de UI ou outra escala de tela.
- O `DataModel` do `.pbix` é binário (ABF/XPress9), então a expressão DAX de `Ticket Medio` não é
  lida pelo verificador; o L4 aprova pela projeção da medida no Cartão, com essa limitação registrada.
