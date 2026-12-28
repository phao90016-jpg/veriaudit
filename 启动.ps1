$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
Write-Host "VeriAudit v2.1 · React Web 工作台" -ForegroundColor Cyan
if (-not (Test-Path "node_modules\hardhat") -or -not (Test-Path "frontend\node_modules\vite")) {
  Write-Host "正在安装项目依赖（首次运行需要几分钟）..." -ForegroundColor Yellow
  npm install --include=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "根依赖安装失败" }
  npm --prefix frontend install --include=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败" }
}
node scripts/start-web.mjs --no-open
if ($LASTEXITCODE -ne 0) { throw "Web 启动失败，请查看 .runtime 下的日志" }
Write-Host "VeriAudit 已启动：http://127.0.0.1:8787" -ForegroundColor Green
Write-Host "本地链 RPC：http://127.0.0.1:8545" -ForegroundColor DarkGray
Write-Host "打开浏览器访问：http://127.0.0.1:8787" -ForegroundColor Green
