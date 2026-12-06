chcp 65001 > $null
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location -Path $PSScriptRoot

Write-Host ""
Write-Host "  * Internet Radar - Radar Hub" -ForegroundColor Cyan
Write-Host "  ----------------------------------------" -ForegroundColor DarkGray
Write-Host ""

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "  [ERROR] Node.js not found" -ForegroundColor Red
  Write-Host "  Install Node.js 18+ from https://nodejs.org"
  Write-Host ""
  Read-Host "Press Enter to exit"
  exit 1
}
Write-Host ("  Node.js " + (& node -v)) -ForegroundColor DarkGray

$dist = Join-Path $PSScriptRoot "web\dist\index.html"
if (-not (Test-Path $dist)) {
  Write-Host ""
  Write-Host "  [1/2] Building frontend for the first time (~30s)..." -ForegroundColor Yellow
  $pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
  if (-not $pnpmCmd) {
    Write-Host "  [ERROR] pnpm required: npm i -g pnpm" -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
  }
  Push-Location (Join-Path $PSScriptRoot "web")
  & pnpm install --silent
  & pnpm build
  Pop-Location
  if (-not (Test-Path $dist)) {
    Write-Host "  [ERROR] Frontend build failed" -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
  }
  Write-Host "  Frontend ready" -ForegroundColor Green
}

# 自动探测本地代理（GitHub 下载通常需要）
$proxyPorts = @(7890, 7897, 10808, 1080)
$foundProxy = $null
foreach ($port in $proxyPorts) {
  try {
    $tcp = New-Object Net.Sockets.TcpClient
    $tcp.Connect("127.0.0.1", $port)
    if ($tcp.Connected) { $foundProxy = $port; $tcp.Close(); break }
    $tcp.Close()
  } catch { }
}
if ($foundProxy) {
  $env:HTTP_PROXY = "http://127.0.0.1:$foundProxy"
  $env:HTTPS_PROXY = "http://127.0.0.1:$foundProxy"
  Write-Host ("  Proxy detected: 127.0.0.1:" + $foundProxy) -ForegroundColor DarkGray
} else {
  Write-Host "  No local proxy detected (direct connection)" -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "  [2/2] Starting server, browser will open automatically..." -ForegroundColor DarkGray
Write-Host "  Close this window to stop the server." -ForegroundColor DarkGray
Write-Host ""

Start-Process "http://127.0.0.1:8790" -ErrorAction SilentlyContinue

& node (Join-Path $PSScriptRoot "src\server.js")

Write-Host ""
Write-Host "  Server stopped." -ForegroundColor DarkGray
Read-Host "Press Enter to exit"
