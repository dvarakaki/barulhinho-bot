# Mantém o bot rodando: se ele cair, espera 10 s e liga de novo.
# A saída vai para dados\bot.log (troca de arquivo ao passar de 5 MB).
# Usado pela tarefa "Barulhinho - bot" (veja instalar-inicializacao.ps1).
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
New-Item -ItemType Directory -Force -Path 'dados' | Out-Null
$log = Join-Path $root 'dados\bot.log'

function Write-Log([string]$text) {
  Add-Content -Path $log -Encoding UTF8 -Value ('[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $text)
}

while ($true) {
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
  Write-Log 'iniciando o bot'
  # cmd faz o redirecionamento para não mudar a codificação (UTF-8) da saída do Node.
  cmd.exe /c "node src\main.ts --sem-site >> `"$log`" 2>&1"
  Write-Log "o bot parou (codigo $LASTEXITCODE); ligando de novo em 10 s"
  Start-Sleep -Seconds 10
}
