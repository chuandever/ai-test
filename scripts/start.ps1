$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot '..\dist\cli.js') @args
exit $LASTEXITCODE