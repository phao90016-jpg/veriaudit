# VeriAudit 一键启动
# 用法：右键「使用 PowerShell 运行」，或在终端执行 .\启动.ps1
# 需要：Node.js 18+、Python 3.10+、npm

$ErrorActionPreference = "Continue"
$proj = $PSScriptRoot
Set-Location $proj

# 找 Python：优先环境变量 $env:PYTHON，其次 PATH 里的 python
$py = $env:PYTHON
if (-not $py) {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { $py = $cmd.Source }
}
if (-not $py) {
    Write-Host "未找到 Python，请先安装 Python 3.10+ 并加入 PATH" -ForegroundColor Red
    exit 1
}
Write-Host "使用 Python: $py" -ForegroundColor Gray

function Test-Rpc {
    try {
        $body = '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}'
        $r = Invoke-WebRequest "http://127.0.0.1:8545" -Method Post -Body $body `
            -ContentType "application/json" -UseBasicParsing -TimeoutSec 3
        return $true
    } catch { return $false }
}

function Test-Streamlit {
    try {
        $r = Invoke-WebRequest "http://127.0.0.1:8501" -UseBasicParsing -TimeoutSec 3
        return $r.StatusCode -eq 200
    } catch { return $false }
}

# 1. 本地链
if (Test-Rpc) {
    Write-Host "[1/4] 本地链已在运行" -ForegroundColor Green
} else {
    Write-Host "[1/4] 启动本地链（新窗口）..." -ForegroundColor Yellow
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$proj'; npx hardhat node"
    Start-Sleep -Seconds 8
}

# 2. 部署合约
Write-Host "[2/4] 部署合约..." -ForegroundColor Yellow
npx hardhat run scripts/deploy.js --network localhost

# 3. 造演示数据
$env:RPC_URL = "http://127.0.0.1:8545"
$env:CONTRACT_ADDRESS = (Get-Content "$proj\experiments\contract.json" -Raw | ConvertFrom-Json).address
Write-Host "[3/4] 造演示数据（合约 $env:CONTRACT_ADDRESS）..." -ForegroundColor Yellow
Push-Location "$proj\experiments"
& $py seed_demo.py
Pop-Location

# 4. 启动界面
if (Test-Streamlit) {
    Write-Host "[4/4] Streamlit 已在运行，直接打开 http://localhost:8501" -ForegroundColor Green
    Start-Process "http://localhost:8501"
} else {
    Write-Host "[4/4] 启动 Streamlit，浏览器打开 http://localhost:8501" -ForegroundColor Yellow
    Start-Process "http://localhost:8501"
    & $py -m streamlit run app.py
}
