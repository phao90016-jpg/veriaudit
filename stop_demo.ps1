# Stop only VeriAudit demo listeners on ports 9545 and 8501.
$ports = @(9545, 8501)
$stopped = $false

foreach ($port in $ports) {
    $lines = netstat -ano | Select-String ":$port\s"
    $listeners = $lines | Select-String "LISTENING"
    foreach ($line in $listeners) {
        if ($line.Line -match "\s(\d+)\s*$") {
            $processId = [int]$Matches[1]
            Write-Host "Stopping process tree on port ${port}: PID $processId" -ForegroundColor Yellow
            taskkill /PID $processId /T /F | Out-Null
            Start-Sleep -Milliseconds 300
            if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
                Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
            }
            $stopped = $true
        }
    }
}

if ($stopped) {
    Write-Host "VeriAudit demo services stopped." -ForegroundColor Green
} else {
    Write-Host "No listeners found on 9545 or 8501." -ForegroundColor Gray
}
