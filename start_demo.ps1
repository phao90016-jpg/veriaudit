# VeriAudit one-click startup (ASCII-only for Windows PowerShell)

$ErrorActionPreference = "Stop"
$proj = $PSScriptRoot
$runDir = Join-Path $proj ".run"
$nodeOut = Join-Path $runDir "hardhat-node.log"
$nodeErr = Join-Path $runDir "hardhat-node.err.log"
$webOut = Join-Path $runDir "streamlit.log"
$webErr = Join-Path $runDir "streamlit.err.log"
$rpcUrl = "http://127.0.0.1:9545"
$webUrl = "http://localhost:8501"

New-Item -ItemType Directory -Force -Path $runDir | Out-Null
Set-Location $proj

$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
    Write-Host "npm not found. Install Node.js 18+ and add it to PATH." -ForegroundColor Red
    exit 1
}
$npm = $npmCommand.Source

$python = $env:PYTHON
if (-not $python) {
    $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCommand) { $python = $pythonCommand.Source }
}
if (-not $python) {
    Write-Host "Python not found. Install Python 3.10+ and add it to PATH." -ForegroundColor Red
    exit 1
}
if (-not (Test-Path (Join-Path $proj "models\Qwen3-0.6B\model.safetensors"))) {
    Write-Host "Qwen3-0.6B model not found. Run: npm run model:download" -ForegroundColor Red
    exit 1
}

function Test-Rpc {
    try {
        $body = '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'
        $response = Invoke-WebRequest -Uri $rpcUrl -Method Post -Body $body `
            -ContentType "application/json" -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Test-Web {
    try {
        $response = Invoke-WebRequest -Uri $webUrl -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Wait-Ready($Mode, $Seconds, $Label) {
    for ($i = 0; $i -lt $Seconds; $i++) {
        $ready = if ($Mode -eq "rpc") { Test-Rpc } else { Test-Web }
        if ($ready) { return $true }
        Start-Sleep -Seconds 1
        if ($i -in 9, 19, 39) {
            Write-Host "  Waiting for $Label..." -ForegroundColor DarkGray
        }
    }
    return $false
}

Write-Host "[1/4] Checking local Hardhat node..." -ForegroundColor Cyan
if (Test-Rpc) {
    Write-Host "  Reusing node on 9545." -ForegroundColor Green
} else {
    Write-Host "  Starting Hardhat node. Log: $nodeOut"
    Start-Process -FilePath "cmd.exe" `
        -ArgumentList "/c", "npm run node" `
        -WorkingDirectory $proj `
        -WindowStyle Hidden `
        -RedirectStandardOutput $nodeOut `
        -RedirectStandardError $nodeErr | Out-Null
    if (-not (Wait-Ready "rpc" 60 "Hardhat node")) {
        Write-Host "Hardhat node failed to start. Check:" -ForegroundColor Red
        Write-Host "  $nodeOut"
        Write-Host "  $nodeErr"
        exit 1
    }
    Write-Host "  Node ready: $rpcUrl" -ForegroundColor Green
}

Write-Host "[2/4] Compiling and deploying VeriAudit..." -ForegroundColor Cyan
& $npm run deploy | Tee-Object -FilePath (Join-Path $runDir "deploy.log")
if ($LASTEXITCODE -ne 0) {
    Write-Host "Deploy failed. Check $(Join-Path $runDir 'deploy.log')" -ForegroundColor Red
    exit 1
}
Write-Host "  Contract deployed." -ForegroundColor Green

Write-Host "[3/4] Starting Streamlit workbench..." -ForegroundColor Cyan
if (Test-Web) {
    Write-Host "  Reusing Streamlit on 8501." -ForegroundColor Green
} else {
    Write-Host "  Starting Streamlit. Log: $webOut"
    Start-Process -FilePath $python `
        -ArgumentList @(
            "-m", "streamlit", "run", "app.py",
            "--server.headless", "true",
            "--server.port", "8501"
        ) `
        -WorkingDirectory $proj `
        -WindowStyle Hidden `
        -RedirectStandardOutput $webOut `
        -RedirectStandardError $webErr | Out-Null
    if (-not (Wait-Ready "web" 60 "Streamlit")) {
        Write-Host "Streamlit failed to start. Check:" -ForegroundColor Red
        Write-Host "  $webOut"
        Write-Host "  $webErr"
        exit 1
    }
    Write-Host "  Workbench ready: $webUrl" -ForegroundColor Green
}

Write-Host "[4/4] Opening user and provider windows..." -ForegroundColor Cyan
Start-Process "${webUrl}/?view=user"
Start-Sleep -Milliseconds 500
Start-Process "${webUrl}/?view=provider"

Write-Host ""
Write-Host "VeriAudit started." -ForegroundColor Green
Write-Host "User:     ${webUrl}/?view=user"
Write-Host "Provider: ${webUrl}/?view=provider"
Write-Host "Stop: double-click the stop .cmd file." -ForegroundColor Yellow
