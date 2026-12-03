"""BoardGuard 命令入口。

v0.1 为骨架：三个命令都只解析参数并明确返回“未实现”，
不输出任何伪造的审查结论。
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Sequence

from . import __version__

NOT_IMPLEMENTED = 2


def _not_implemented(command: str, project: str) -> int:
    payload = {
        "ok": False,
        "command": command,
        "project": project,
        "status": "not_implemented",
        "message": "v0.1 骨架阶段：审查能力尚未实现，详见 docs/验收表.md。",
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return NOT_IMPLEMENTED


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="boardguard",
        description="投板前的 AI 电路审查与修复 Agent",
    )
    parser.add_argument("--version", action="version", version=f"boardguard {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="审查工程，输出问题清单与证据")
    p_check.add_argument("project", help=".eprj3 工程路径")

    p_fix = sub.add_parser("fix", help="生成修复补丁（默认写入新副本）")
    p_fix.add_argument("project", help=".eprj3 工程路径")
    p_fix.add_argument("--in-place", action="store_true", help="直接修改原工程（默认不修改原文件）")

    p_verify = sub.add_parser("verify", help="复查修复结果是否引入新问题")
    p_verify.add_argument("project", help="修复后的 .eprj3 工程路径")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return _not_implemented(args.command, args.project)


if __name__ == "__main__":
    sys.exit(main())
