#!/usr/bin/env python3
"""Simple static SQL checker script bundled with the sql-audit-demo progressive skill."""

import json
import re
import sys


RULES = [
    ("R001", "HIGH", r"\b(DELETE\s+FROM|UPDATE)\b(?![\s\S]*\bWHERE\b)", "UPDATE/DELETE 语句缺少 WHERE 条件"),
    ("R002", "HIGH", r"\b(DROP\s+TABLE|TRUNCATE\s+TABLE)\b", "包含高危 DROP/TRUNCATE 操作"),
    ("P001", "MEDIUM", r"\bSELECT\s+\*", "使用了 SELECT *，建议显式指定列名"),
    ("P002", "MEDIUM", r"\bLIKE\s+'%[^']*'", "使用了前置通配符 LIKE '%...'，可能导致索引失效"),
]


def audit_sql(sql: str) -> dict:
    findings = []
    for code, severity, pattern, message in RULES:
        if re.search(pattern, sql, flags=re.IGNORECASE):
            findings.append({"rule": code, "severity": severity, "message": message})
    return {
        "passed": len(findings) == 0,
        "issue_count": len(findings),
        "findings": findings,
    }


if __name__ == "__main__":
    sql_input = " ".join(sys.argv[1:]) if len(sys.argv) > 1 else sys.stdin.read()
    print(json.dumps(audit_sql(sql_input), ensure_ascii=False, indent=2))
