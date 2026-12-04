# Quickstart：一条命令复现测试与真实板审查（Windows / PowerShell 5.1+）
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/quickstart.ps1
#   或 npm run quickstart
#
# 退出码：
#   0 = 全流程通过（测试通过 + 审查跑完；审查结果里的 findings / 待确认是审查结论，不是脚本失败）
#   1 = 环境或依赖准备失败（Node 版本不够、npm 安装失败）
#   2 = 测试失败
#   3 = 真实板审查执行失败（工程打不开、导不出网表、配置不合法）
#   4 = 脚本自身异常
param(
  [string]$Project = 'samples\real-projects\intercom\嘉立创工程.eprj3',
  [string]$Config = 'configs\intercom.config.json',
  [string]$OutDir = 'out\quickstart',
  [switch]$SkipTests,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Write-Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Fail($code, $message) {
  Write-Host ''
  Write-Host "[quickstart] 失败：$message" -ForegroundColor Red
  exit $code
}

try {
  Write-Host "BoardGuard quickstart（仓库根目录：$root）"

  Write-Step '1/4 检查 Node.js'
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { Fail 1 '找不到 node。请安装 Node.js >= 22（https://nodejs.org）。' }
  $nodeVersion = (& node -p 'process.versions.node').Trim()
  if ($LASTEXITCODE -ne 0) { Fail 1 'node 无法执行。' }
  $nodeMajor = [int]($nodeVersion.Split('.')[0])
  if ($nodeMajor -lt 22) { Fail 1 "Node $nodeVersion 太旧；package.json 要求 >= 22。" }
  Write-Host "   node $nodeVersion"

  Write-Step '2/4 安装依赖（本项目零运行时依赖）'
  if ($SkipInstall) {
    Write-Host '   已按 -SkipInstall 跳过'
  } elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    if (Test-Path 'package-lock.json') { & npm ci --no-audit --no-fund } else { & npm install --no-audit --no-fund }
    if ($LASTEXITCODE -ne 0) { Fail 1 'npm 安装失败（零依赖项目，通常是网络或 npm 环境问题）。' }
    Write-Host '   npm 安装完成'
  } else {
    Write-Host '   没有 npm，跳过（零依赖不影响后续步骤）'
  }

  Write-Step '3/4 跑回归测试'
  if ($SkipTests) {
    Write-Host '   已按 -SkipTests 跳过'
  } else {
    & node --test
    if ($LASTEXITCODE -ne 0) { Fail 2 'node --test 未通过，先修测试。' }
  }

  Write-Step '4/4 真实板审查（对讲机完整工程 + configs/intercom.config.json）'
  if (-not (Test-Path $Project)) { Fail 3 "找不到工程：$Project" }
  if (-not (Test-Path $Config)) { Fail 3 "找不到配置：$Config" }
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  # 被中断或超时的 invoke 会把 EDA 的唯一渲染槽留在一个 alive 但没有工程的会话上，
  # 之后每次审查都会 300 s 超时。先自检一次，失败后再自检+重试一次。
  if (Test-Path 'scripts\eda-sessions.mjs') { & node scripts/eda-sessions.mjs --clean }
  & node scripts/review-project.mjs $Project $Config $OutDir
  $reviewExit = $LASTEXITCODE
  if ($reviewExit -eq 1 -and (Test-Path 'scripts\eda-sessions.mjs')) {
    Write-Host '   首次审查失败，清理可能的僵尸渲染槽后重试一次……' -ForegroundColor Yellow
    & node scripts/eda-sessions.mjs --clean
    & node scripts/review-project.mjs $Project $Config $OutDir
    $reviewExit = $LASTEXITCODE
  }
  if ($reviewExit -eq 1) { Fail 3 '审查执行失败（工程打不开、导不出网表或配置不合法）。可先运行 node scripts/eda-sessions.mjs --clean --json 看是否有僵尸渲染槽占住会话。' }
  if (@(0, 2, 3) -notcontains $reviewExit) { Fail 3 "审查以非预期退出码 $reviewExit 结束。" }

  $reportName = [System.IO.Path]::GetFileNameWithoutExtension($Project) + '.review.json'
  $json = Join-Path $OutDir $reportName
  if (-not (Test-Path $json)) { Fail 3 "审查报告没有落盘：$json" }

  Write-Host ''
  Write-Host '---- 审查摘要 ----'
  & node scripts/quickstart-summary.mjs $json
  if ($LASTEXITCODE -ne 0) { Fail 3 '读取审查报告失败。' }

  Write-Host ''
  Write-Host '[quickstart] 完成：测试通过，真实板审查已跑完。' -ForegroundColor Green
  exit 0
} catch {
  Write-Host ''
  Write-Host ('[quickstart] 异常：' + $_.Exception.Message) -ForegroundColor Red
  exit 4
}