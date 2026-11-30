# Faz o bot ligar sozinho quando você entra no Windows (Agendador de Tarefas).
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-inicializacao.ps1           instala e liga agora
#   powershell -ExecutionPolicy Bypass -File scripts\instalar-inicializacao.ps1 -Remover  para e remove
param([switch]$Remover)

$ErrorActionPreference = 'Stop'
$taskName = 'Barulhinho - bot'
$root = Split-Path -Parent $PSScriptRoot

$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
}
# Encerra um bot que tenha sobrado (o loop do PowerShell e o Node), para não abrir a sessão duas vezes.
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -and ($_.CommandLine -like '*rodar-bot.ps1*' -or $_.CommandLine -like '*src\main.ts --sem-site*') } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

if ($Remover) {
  Write-Host "Tarefa '$taskName' removida e bot parado."
  return
}

$script = Join-Path $root 'scripts\rodar-bot.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Bot de WhatsApp que transforma video com /som em figurinha com som.' | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Tarefa '$taskName' instalada e iniciada. Log: $root\dados\bot.log"
