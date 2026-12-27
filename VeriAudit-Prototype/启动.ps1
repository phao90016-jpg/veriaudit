$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
Write-Host "VeriAudit · 可信 AI 推理审计平台" -ForegroundColor Cyan
if (-not (Test-Path "node_modules\hardhat") -or -not (Test-Path "frontend\node_modules\vite")) {
  Write-Host "正在安装项目依赖（首次运行需要几分钟）..." -ForegroundColor Yellow
  npm install --include=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "根依赖安装失败" }
  npm --prefix frontend install --include=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败" }
}
node scripts/start.mjs
if ($LASTEXITCODE -ne 0) { throw "启动失败，请查看 .runtime 下的日志" }
