[CmdletBinding()]
param(
  [switch]$Yes,
  [switch]$NoShortcut,
  [switch]$LocalCmd
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir '..')).Path

Write-Host '=== EchoFlow — Instalador Windows (PDF-44) ===' -ForegroundColor Cyan
Write-Host "Diretório do repositório: $RepoRoot"

# 1. Verificar Node.js >= 20
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Node.js não encontrado no PATH. Instale Node.js >= 20 em https://nodejs.org/ e execute novamente.'
  exit 1
}

$nodeVersionRaw = (& $nodeCmd.Source -v).Trim()
if ($nodeVersionRaw -notmatch '^v(\d+)\.') {
  Write-Error "Não foi possível interpretar a versão do Node.js: $nodeVersionRaw"
  exit 1
}
$nodeMajor = [int]$Matches[1]
if ($nodeMajor -lt 20) {
  Write-Error "Node.js >= 20 é obrigatório (encontrado: $nodeVersionRaw)."
  exit 1
}
Write-Host "Node.js verificado: $nodeVersionRaw ($($nodeCmd.Source))" -ForegroundColor Green

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
$npxCmd = Get-Command npx -ErrorAction SilentlyContinue
if (-not $npmCmd -or -not $npxCmd) {
  Write-Error 'npm/npx não encontrado no PATH.'
  exit 1
}

Push-Location $RepoRoot
try {
  # 2. Instalar dependências exatamente conforme package-lock.json
  Write-Host "`n[1/4] Executando npm ci..." -ForegroundColor Cyan
  & $npmCmd.Source ci
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  # 3. Instalar Chromium do Playwright (para modo navegador fixture e e2e)
  Write-Host "`n[2/4] Instalando Chromium do Playwright..." -ForegroundColor Cyan
  & $npxCmd.Source playwright install chromium
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  # 4. Compilar servidor MCP TypeScript
  Write-Host "`n[3/4] Compilando EchoFlow (npm run build)..." -ForegroundColor Cyan
  & $npmCmd.Source run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  # 5. Imprimir comandos de configuração dos harnesses (NUNCA altera configs automaticamente)
  Write-Host "`n[4/4] Comandos para conectar Claude Code / Antigravity (nenhuma configuração foi alterada):" -ForegroundColor Cyan
  & $nodeCmd.Source (Join-Path $RepoRoot 'scripts\harness-config.mjs') --desktop
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

# 6. Criar atalho para o EchoFlow App (app/desktop.mjs) — pergunta antes, salvo -Yes
$createShortcut = $false
if ($NoShortcut) {
  $createShortcut = $false
} elseif ($Yes) {
  $createShortcut = $true
} else {
  $answer = Read-Host "`nDeseja criar o atalho do EchoFlow App? [s/N]"
  if ($answer -match '^(s|sim|y|yes)$') {
    $createShortcut = $true
  }
}

if ($createShortcut) {
  $desktopLauncher = Join-Path $RepoRoot 'app\desktop.mjs'
  $vbsLauncher = Join-Path $RepoRoot 'EchoFlow.vbs'
  $wscriptExe = Join-Path $env:WINDIR 'System32\wscript.exe'
  if ($LocalCmd) {
    $cmdPath = Join-Path $RepoRoot 'EchoFlow-App.cmd'
    $cmdContent = "@echo off`r`ncd /d `"$RepoRoot`"`r`n`"$($nodeCmd.Source)`" `"$desktopLauncher`" %*`r`n"
    Set-Content -Path $cmdPath -Value $cmdContent -Encoding Ascii
    Write-Host "Atalho local criado/atualizado (idempotente): $cmdPath" -ForegroundColor Green
  } else {
    $startMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    if (Test-Path $startMenuDir) {
      $lnkPath = Join-Path $startMenuDir 'EchoFlow.lnk'
      $shell = New-Object -ComObject WScript.Shell
      $shortcut = $shell.CreateShortcut($lnkPath)
      if ((Test-Path $vbsLauncher) -and (Test-Path $wscriptExe)) {
        $shortcut.TargetPath = $wscriptExe
        $shortcut.Arguments = "`"$vbsLauncher`""
      } else {
        $shortcut.TargetPath = $nodeCmd.Source
        $shortcut.Arguments = "`"$desktopLauncher`""
      }
      $shortcut.WorkingDirectory = $RepoRoot
      $shortcut.Description = 'EchoFlow — App local (127.0.0.1)'
      $shortcut.Save()
      Write-Host "Atalho no Menu Iniciar criado/atualizado (idempotente): $lnkPath" -ForegroundColor Green
    } else {
      $cmdPath = Join-Path $RepoRoot 'EchoFlow-App.cmd'
      $cmdContent = "@echo off`r`ncd /d `"$RepoRoot`"`r`n`"$($nodeCmd.Source)`" `"$desktopLauncher`" %*`r`n"
      Set-Content -Path $cmdPath -Value $cmdContent -Encoding Ascii
      Write-Host "Menu Iniciar indisponível; atalho .cmd criado/atualizado: $cmdPath" -ForegroundColor Green
    }
  }
} else {
  Write-Host "`nAtalho não criado. Para abrir o app manualmente, execute:" -ForegroundColor Yellow
  Write-Host "  npm run app"
}

Write-Host "`nInstalação concluída com sucesso." -ForegroundColor Green
