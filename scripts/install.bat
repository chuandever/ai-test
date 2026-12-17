chcp 65001 >nul
@echo off
setlocal
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js。
  echo 请先安装 Node.js 22 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)

for /f %%i in ('node -p "process.versions.node.split('.')[0]"') do set MAJOR=%%i
if %MAJOR% LSS 22 (
  echo 需要 Node.js 22 或更高版本，当前为：
  node -v
  pause
  exit /b 1
)

set PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

if exist package-lock.json (
  call npm ci --no-audit --no-fund
) else (
  call npm install --no-audit --no-fund
)
if errorlevel 1 (
  echo 依赖安装失败。
  pause
  exit /b 1
)

call npm run build
if errorlevel 1 (
  echo 构建失败。
  pause
  exit /b 1
)

echo.
echo 安装完成。运行方式：
echo   scripts\start.bat --help
echo   node dist\cli.js --help
pause