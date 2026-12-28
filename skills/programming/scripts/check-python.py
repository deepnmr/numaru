#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
# noqa: SIZE_OK  — one visitor plus its rule table; a split would only add imports between halves
"""Strict-rule checker for Python sources, part of the `programming` skill.

Run it on files or folders after an edit:

    python3 check-python.py <file-or-dir>...
    uv run check-python.py <file-or-dir>...

Rule ids and the trailing marker that waives each one on its line:

    cast-any              cast(Any, ...) in any spelling              (none)
    type-ignore           a `# type: ignore` comment                  (none)
    pyright-ignore        a `# pyright: ignore` comment               (none)
    bare-except           `except:` without a class                   (none)
    silent-except         a handler whose only statement is pass/...  (none)
    no-asyncio            importing asyncio                           # noqa: ANYIO_OK
    no-pandas             importing pandas                            # noqa: PANDAS_OK
    mutable-dataclass     @dataclass lacking frozen=True              # noqa: MUTABLE_OK
    missing-slots         @dataclass lacking slots=True               # noqa: SLOTS_OK
    raw-dict-return       a def annotated `-> dict`                   # noqa: DICT_OK
    missing-assert-never  match whose `case _:` lacks assert_never    # noqa: MATCH_OK (match line)
    generic-exception     ValueError/TypeError/RuntimeError/KeyError
                          raised with only string arguments           # noqa: GENERIC_ERR_OK
    no-object             `object` inside an annotation               # noqa: OBJECT_OK
    if-elif-on-variant    if/elif chain over isinstance or enum ==/is # noqa: IF_VARIANT_OK
    oversized-module      more than 250 pure lines of code            # noqa: SIZE_OK (first 10 lines)
    broad-except          `except Exception` / `except BaseException` # noqa: BROAD_EXCEPT_OK
    syntax-error          the file does not parse                     (none)

Pure lines of code are lines that are neither blank nor start with `#`.
Comments are found with `tokenize`, so text inside strings never counts.

Exit status: 0 when clean or when no .py file was found, 1 when something was
reported, 2 for a usage problem such as a path that does not exist.
"""

from __future__ import annotations

import ast
import io
import re
import sys
import tokenize
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Iterator

if sys.version_info < (3, 10):
    sys.stderr.write("check-python: needs Python 3.10 or newer (use `uv run` or a python3.10+ binary)\n")
    raise SystemExit(2)

TOOL = "check-python"
PURE_LOC_LIMIT = 250
SIZE_MARKER_LINES = 10

SKIPPED_FOLDERS = frozenset(
    {
        "node_modules",
        "__pycache__",
        ".basedpyright",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".eggs",
        ".git",
        ".hg",
        ".svn",
        ".tox",
        ".nox",
        ".venv",
        "venv",
        ".env",
        "env",
        "build",
        "dist",
    },
)

IGNORE_COMMENT = re.compile(r"#\s*(type|pyright)\s*:\s*ignore\b")


def waiver(tag: str, edge: str = "") -> re.Pattern[str]:
    """Pattern for the trailing `# noqa: <TAG>` marker; the import waivers also need a word edge."""
    return re.compile(r"#\s*noqa:\s*" + tag + edge)


ANYIO_OK = waiver("ANYIO_OK", r"\b")
PANDAS_OK = waiver("PANDAS_OK", r"\b")
MUTABLE_OK = waiver("MUTABLE_OK")
SLOTS_OK = waiver("SLOTS_OK")
DICT_OK = waiver("DICT_OK")
MATCH_OK = waiver("MATCH_OK")
GENERIC_ERR_OK = waiver("GENERIC_ERR_OK")
OBJECT_OK = waiver("OBJECT_OK")
IF_VARIANT_OK = waiver("IF_VARIANT_OK")
SIZE_OK = waiver("SIZE_OK")
BROAD_EXCEPT_OK = waiver("BROAD_EXCEPT_OK")


@dataclass(frozen=True, slots=True)
class Ban:
    """A module that must not be imported, with its rule id and waiver."""

    rule: str
    waived_by: re.Pattern[str]
    hint: str


BANNED_MODULES = {
    "pandas": Ban("no-pandas", PANDAS_OK, "pandas is banned, reach for polars (waive: `# noqa: PANDAS_OK`)"),
    "asyncio": Ban("no-asyncio", ANYIO_OK, "asyncio is banned, reach for anyio (waive: `# noqa: ANYIO_OK`)"),
}
LOOSE_ERRORS = frozenset({"KeyError", "RuntimeError", "TypeError", "ValueError"})
TOO_WIDE = frozenset({"BaseException", "Exception"})


@dataclass(frozen=True, slots=True)
class Finding:
    """One reported problem, printed as `<file>:<line>:<col>: [<rule>] <message>`."""

    path: Path
    line: int
    col: int
    rule: str
    message: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}:{self.col}: [{self.rule}] {self.message}"


def tail_name(node: ast.AST | None) -> str | None:
    """`x` for a bare name `x` and for an attribute access `a.b.x`."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def flag_value(call: ast.Call, key: str) -> bool:
    """Truth of a literal keyword such as `frozen=True`; anything else counts as unset."""
    for keyword in call.keywords:
        if keyword.arg == key and isinstance(keyword.value, ast.Constant):
            return bool(keyword.value.value)
    return False


def dataclass_call(decorator: ast.expr) -> tuple[bool, ast.Call | None]:
    """Whether a decorator is @dataclass, plus the call node when it has arguments."""
    if isinstance(decorator, ast.Call):
        found, _ = dataclass_call(decorator.func)
        return (True, decorator) if found else (False, None)
    return tail_name(decorator) == "dataclass", None


def is_wildcard(pattern: ast.pattern) -> bool:
    """`case _:` or `case _ as name:`."""
    if not isinstance(pattern, ast.MatchAs):
        return False
    inner = pattern.pattern
    if inner is None:
        return True
    return isinstance(inner, ast.MatchAs) and inner.pattern is None and inner.name is None


def calls_assert_never(body: list[ast.stmt]) -> bool:
    """A direct `assert_never(...)` statement among the case body."""
    return any(
        isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call) and tail_name(stmt.value.func) == "assert_never"
        for stmt in body
    )


def tests_variant(test: ast.expr) -> bool:
    """An isinstance() call, or `==`/`is` against an attribute such as `Color.RED`."""
    if isinstance(test, ast.Call) and isinstance(test.func, ast.Name) and test.func.id == "isinstance":
        return True
    if not isinstance(test, ast.Compare) or len(test.ops) != 1:
        return False
    if not isinstance(test.ops[0], (ast.Eq, ast.Is)):
        return False
    return isinstance(test.comparators[0], ast.Attribute) or isinstance(test.left, ast.Attribute)


def only_text_args(call: ast.Call) -> bool:
    """Every positional argument is a string literal or an f-string (and there is one)."""
    if not call.args:
        return False
    return all(
        isinstance(arg, ast.JoinedStr) or (isinstance(arg, ast.Constant) and isinstance(arg.value, str))
        for arg in call.args
    )


class RuleVisitor(ast.NodeVisitor):
    """Walks one module and collects every syntax-tree rule hit."""

    def __init__(self, path: Path, lines: list[str]) -> None:
        self.path = path
        self.lines = lines
        self.found: list[Finding] = []

    def text_of(self, line: int) -> str:
        return self.lines[line - 1] if 0 < line <= len(self.lines) else ""

    def add(self, rule: str, node: ast.expr | ast.stmt | ast.excepthandler, message: str) -> None:
        self.found.append(Finding(self.path, node.lineno, node.col_offset + 1, rule, message))

    def visit_Call(self, node: ast.Call) -> None:
        if tail_name(node.func) == "cast" and node.args and tail_name(node.args[0]) == "Any":
            self.add("cast-any", node, "cast(Any, ...) hides the type; narrow with isinstance/TypeGuard or model it as a Protocol/TypedDict")
        self.generic_visit(node)

    def visit_ExceptHandler(self, node: ast.ExceptHandler) -> None:
        if node.type is None:
            self.add("bare-except", node, "`except:` with no class; name the exact exception you expect")
        else:
            wide = tail_name(node.type)
            if wide in TOO_WIDE and not BROAD_EXCEPT_OK.search(self.text_of(node.lineno)):
                self.add("broad-except", node, f"`except {wide}` catches far too much; catch the specific exception instead")
        if len(node.body) == 1:
            only = node.body[0]
            if isinstance(only, ast.Pass):
                self.add("silent-except", only, "handler is just `pass`; log it, re-raise it, or really handle it")
            if isinstance(only, ast.Expr) and isinstance(only.value, ast.Constant) and only.value.value is Ellipsis:
                self.add("silent-except", only, "handler is just `...`; log it, re-raise it, or really handle it")
        self.generic_visit(node)

    def banned(self, module: str, node: ast.stmt) -> None:
        ban = BANNED_MODULES.get(module.split(".")[0])
        if ban is not None and not ban.waived_by.search(self.text_of(node.lineno)):
            self.add(ban.rule, node, ban.hint)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            self.banned(alias.name, node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self.banned(node.module or "", node)

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for decorator in node.decorator_list:
            found, call = dataclass_call(decorator)
            if not found:
                continue
            line = self.text_of(decorator.lineno)
            if not (call is not None and flag_value(call, "frozen")) and not MUTABLE_OK.search(line):
                self.add("mutable-dataclass", decorator, f"{node.name}: @dataclass needs frozen=True")
            if not (call is not None and flag_value(call, "slots")) and not SLOTS_OK.search(line):
                self.add("missing-slots", decorator, f"{node.name}: @dataclass needs slots=True")
        self.generic_visit(node)

    def function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        if tail_name(node.returns) == "dict" and not DICT_OK.search(self.text_of(node.lineno)):
            self.add("raw-dict-return", node, f"`{node.name}` is typed `-> dict`; return a TypedDict, dataclass or Pydantic model")
        params = node.args
        annotations = [arg.annotation for arg in (*params.args, *params.posonlyargs, *params.kwonlyargs)]
        annotations.extend(extra.annotation for extra in (params.vararg, params.kwarg) if extra is not None)
        annotations.append(node.returns)
        for annotation in annotations:
            self.object_in(annotation)
        self.generic_visit(node)

    visit_FunctionDef = function
    visit_AsyncFunctionDef = function

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        self.object_in(node.annotation)
        self.generic_visit(node)

    def object_in(self, annotation: ast.expr | None) -> None:
        if annotation is None:
            return
        for part in ast.walk(annotation):
            if not (isinstance(part, ast.Name) and part.id == "object"):
                continue
            if OBJECT_OK.search(self.text_of(part.lineno)):
                return
            self.add("no-object", part, "`object` used as a type; write a Protocol, a TypeVar or a union")

    def visit_Match(self, node: ast.Match) -> None:
        if not MATCH_OK.search(self.text_of(node.lineno)):
            closed = any(is_wildcard(case.pattern) and calls_assert_never(case.body) for case in node.cases)
            if not closed:
                self.add("missing-assert-never", node, "match has no `case _: assert_never(x)` fallback")
        self.generic_visit(node)

    def visit_Raise(self, node: ast.Raise) -> None:
        raised = node.exc
        if isinstance(raised, ast.Call):
            name = tail_name(raised.func)
            line = self.text_of(node.lineno)
            if name in LOOSE_ERRORS and only_text_args(raised) and not GENERIC_ERR_OK.search(line):
                self.add("generic-exception", node, f'`raise {name}("...")` carries only text; raise a typed error class')
        self.generic_visit(node)

    def visit_If(self, node: ast.If) -> None:
        if not IF_VARIANT_OK.search(self.text_of(node.lineno)) and tests_variant(node.test):
            rest = node.orelse
            while len(rest) == 1 and isinstance(rest[0], ast.If):
                branch = rest[0]
                if tests_variant(branch.test):
                    self.add("if-elif-on-variant", node, "if/elif over isinstance or enum values; use match/case with assert_never")
                    break
                rest = branch.orelse
        self.generic_visit(node)


def comment_findings(path: Path, source: str) -> Iterator[Finding]:
    """Suppression comments, found as real COMMENT tokens."""
    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except tokenize.TokenError as problem:
        print(f"{TOOL}: could not tokenize {path}: {problem}", file=sys.stderr)
        return
    for token in tokens:
        hit = IGNORE_COMMENT.search(token.string) if token.type == tokenize.COMMENT else None
        if hit is None:
            continue
        kind = hit.group(1)
        rule = "type-ignore" if kind == "type" else "pyright-ignore"
        col = token.start[1] + hit.start() + 1
        yield Finding(path, token.start[0], col, rule, f"`# {kind}: ignore` silences the checker; fix the type itself")


def size_finding(path: Path, lines: list[str]) -> Iterator[Finding]:
    """The whole-file size rule, unless SIZE_OK sits in the opening lines."""
    if any(SIZE_OK.search(line) for line in lines[:SIZE_MARKER_LINES]):
        return
    code = [line for line in lines if line.strip() and not line.lstrip().startswith("#")]
    if len(code) > PURE_LOC_LIMIT:
        message = f"{len(code)} pure LOC, over the limit of {PURE_LOC_LIMIT}; split it by responsibility"
        yield Finding(path, 1, 1, "oversized-module", message)


def check(path: Path) -> list[Finding]:
    source = path.read_text(encoding="utf-8")
    try:
        tree = ast.parse(source, filename=str(path))
    except SyntaxError as problem:
        return [Finding(path, problem.lineno or 1, problem.offset or 1, "syntax-error", f"SyntaxError: {problem.msg}")]
    lines = source.splitlines()
    visitor = RuleVisitor(path, lines)
    visitor.visit(tree)
    return [*visitor.found, *comment_findings(path, source), *size_finding(path, lines)]


def collect(arguments: list[str]) -> list[Path]:
    """Every .py file named or found below the given folders, sorted, without duplicates."""
    picked: set[Path] = set()
    for argument in arguments:
        target = Path(argument).resolve()
        if not target.exists():
            print(f"{TOOL}: no such file or folder: {target}", file=sys.stderr)
            raise SystemExit(2)
        if target.is_dir():
            picked.update(file for file in target.rglob("*.py") if SKIPPED_FOLDERS.isdisjoint(file.parts))
        elif target.suffix == ".py":
            picked.add(target)
    return sorted(picked)


def main(arguments: list[str]) -> int:
    if not arguments:
        print(f"usage: {TOOL}.py <file-or-dir>...", file=sys.stderr)
        return 2
    files = collect(arguments)
    if not files:
        print(f"{TOOL}: found no .py files", file=sys.stderr)
        return 0
    findings = [finding for file in files for finding in check(file)]
    if not findings:
        print(f"no violations in {len(files)} file(s)")
        return 0
    for finding in findings:
        print(finding, file=sys.stderr)
    print(f"\n{len(findings)} violation(s) in {len(files)} file(s)", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
