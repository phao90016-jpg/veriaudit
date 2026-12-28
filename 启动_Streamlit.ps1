# 复用 Python 启动器，在仓库根目录检查节点并启动工作台。
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    $py = $env:PYTHON
    if (-not $py) {
        $py = if (Test-Path ".venv/Scripts/python.exe") { ".venv/Scripts/python.exe" } else { "python" }
    }
    & $py scripts/start.py
    if ($LASTEXITCODE -ne 0) { throw "启动失败，请检查依赖和节点日志。" }
} finally {
    Pop-Location
}
