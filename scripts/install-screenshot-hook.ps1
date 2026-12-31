$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$hookPath = Join-Path $repoRoot ".git\hooks\post-commit"

$hookBody = @'
#!/bin/sh
if [ "$SKIP_SCREENSHOT" = "1" ]; then
  exit 0
fi
if command -v py >/dev/null 2>&1; then
  py scripts/capture-screenshot.py || true
elif command -v python3 >/dev/null 2>&1; then
  python3 scripts/capture-screenshot.py || true
fi
exit 0
'@

Set-Content -Path $hookPath -Value $hookBody -Encoding Ascii -NoNewline
Write-Host "Installed git post-commit screenshot hook at $hookPath"
