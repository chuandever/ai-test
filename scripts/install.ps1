$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host '未检测到 Node.js。请先安装 Node.js 22 或更高版本：https://nodejs.org/'
    exit 1
}

$major = [int](node -p "process.versions.node.split('.')[0]")
if ($major -lt 22) {
    Write-Host "需要 Node.js 22 或更高版本，当前为 $(node -v)。"
    exit 1
}

$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'

if (Test-Path 'package-lock.json') {
    npm ci --no-audit --no-fund
} else {
    npm install --no-audit --no-fund
}
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }

npm run build
if ($LASTEXITCODE -ne 0) { throw '构建失败' }

Write-Host ''
Write-Host '安装完成。运行方式：'
Write-Host '  .\scripts\start.ps1 --help'
Write-Host '  node dist\cli.js --help'