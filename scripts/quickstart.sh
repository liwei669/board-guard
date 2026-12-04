#!/usr/bin/env bash
# Quickstart: 一条命令复现测试与真实板审查（macOS / Linux / WSL）
#
# 用法：bash scripts/quickstart.sh   或   ./scripts/quickstart.sh
#
# 退出码：
#   0 = 全流程通过（测试通过 + 审查跑完；审查结果里可能有 findings / 待确认，那是审查结论，不是脚本失败）
#   1 = 环境或依赖准备失败（Node 版本不够、npm install 失败）
#   2 = 测试失败
#   3 = 真实板审查执行失败（工程打不开、导不出网表、配置错误等）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECT="${PROJECT:-samples/real-projects/intercom/嘉立创工程.eprj3}"
CONFIG="${CONFIG:-configs/intercom.config.json}"
OUT_DIR="${OUT_DIR:-out/quickstart}"

step() { printf '\n== %s\n' "$1"; }
fail() { printf '\n[quickstart] 失败：%s\n' "$2" >&2; exit "$1"; }

printf 'BoardGuard quickstart（仓库根目录：%s）\n' "$ROOT"

step '1/4 检查 Node.js'
command -v node >/dev/null 2>&1 || fail 1 '找不到 node。请安装 Node.js >= 22（https://nodejs.org）。'
NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
[ "$NODE_MAJOR" -ge 22 ] || fail 1 "Node $NODE_VERSION 太旧；package.json 要求 >= 22。"
printf '   node %s\n' "$NODE_VERSION"

step '2/4 安装依赖（本项目零运行时依赖）'
if command -v npm >/dev/null 2>&1; then
  if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
  printf '   npm 安装完成\n'
else
  printf '   没有 npm，跳过（零依赖不影响后续步骤）\n'
fi

step '3/4 跑回归测试'
node --test || fail 2 'node --test 未通过，先修测试。'

step '4/4 真实板审查（对讲机完整工程 + configs/intercom.config.json）'
[ -f "$PROJECT" ] || fail 3 "找不到工程：$PROJECT"
[ -f "$CONFIG" ] || fail 3 "找不到配置：$CONFIG"
mkdir -p "$OUT_DIR"
set +e
node scripts/review-project.mjs "$PROJECT" "$CONFIG" "$OUT_DIR"
REVIEW_EXIT=$?
set -e
case "$REVIEW_EXIT" in
  0|2|3) ;;
  1) fail 3 '审查执行失败（工程打不开、导不出网表或配置不合法）。' ;;
  *) fail 3 "审查以非预期退出码 $REVIEW_EXIT 结束。" ;;
esac

REPORT="$OUT_DIR/$(basename "$PROJECT" .eprj3).review.json"
[ -f "$REPORT" ] || fail 3 "审查报告没有落盘：$REPORT"
node -e "const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); const a = r.audit; console.log('   工程      : ' + r.project.name); console.log('   器件/网络 : ' + r.netlist.components + ' / ' + r.netlist.nets); console.log('   已建模    : ' + a.coverage.modelledComponents.length); console.log('   命中      : ' + a.findings.length + '    待确认: ' + a.unverified.length); console.log('   状态      : ' + r.status + '    PCB 网表一致性: ' + (r.pcb.diffs || []).map(d => d.status).join('/')); console.log('   报告      : ' + require('path').resolve(process.argv[1]));" "$REPORT"

printf '\n[quickstart] 完成：测试通过，真实板审查已跑完。\n'