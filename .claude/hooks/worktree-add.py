#!/usr/bin/env python3
"""Claude Code hook for `git worktree add`, wired for both PreToolUse and PostToolUse (matcher: Bash).

PreToolUse: refuses a worktree outside the main checkout's `.claude/worktrees/`. That folder is
ignored by git, and other tooling recognises worktrees by it.

PostToolUse: runs `scripts/setup-worktree.sh` in the new worktree (bun install, .venv symlink),
so the worktree works straight away. See docs/getting-started/worktrees.md.

Reading the command is best effort. When the hook cannot tell where the worktree goes (a path
computed at runtime, a `cd` it cannot follow), it lets the command through.
"""

from __future__ import annotations  # macOS's system python3 is 3.9

import json
import os
import shlex
import subprocess
import sys

# `git worktree add` options that take a value, so the value is not mistaken for the path.
ADD_OPTIONS_WITH_VALUE = {"-b", "-B", "--reason"}
# Git's own options (before the subcommand) that take a value.
GIT_OPTIONS_WITH_VALUE = {"-C", "-c"}
# Characters that end one command and start the next. A newline is one too: a Bash call can
# hold several commands, one per line.
SEPARATOR_CHARS = "();|&\n"


def split_segments(command: str) -> list[list[str]]:
    # A backslash-newline continues the same command on the next line.
    command = command.replace("\\\n", " ")
    lexer = shlex.shlex(command, posix=True, punctuation_chars="();<>|&\n")
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    segments, current = [], []
    for token in lexer:
        if token and all(c in SEPARATOR_CHARS for c in token):
            segments.append(current)
            current = []
        else:
            current.append(token)
    segments.append(current)
    return [s for s in segments if s]


def resolve(base: str | None, path: str) -> str | None:
    """`path` relative to `base`, or None when either is unknown (a variable, a substitution)."""
    if base is None or "$" in path or "`" in path:
        return None
    return os.path.join(base, os.path.expanduser(path))


def worktree_add_paths(command: str, cwd: str) -> list[str]:
    """Absolute path of every worktree the command adds that the hook can resolve, in order."""
    try:
        segments = split_segments(command)
    except ValueError:
        return []
    paths = []
    base: str | None = cwd
    for tokens in segments:
        if tokens[0] in ("cd", "pushd", "popd"):
            # From here on the directory is unknown, unless it is a plain `cd <path>`.
            base = resolve(base, tokens[1]) if tokens[0] == "cd" and len(tokens) == 2 else None
            continue
        if tokens[0] != "git":
            continue
        i, git_base = 1, base
        while i < len(tokens) and tokens[i].startswith("-"):
            if tokens[i] == "-C" and i + 1 < len(tokens):
                git_base = resolve(git_base, tokens[i + 1])
            i += 2 if tokens[i] in GIT_OPTIONS_WITH_VALUE else 1
        if tokens[i : i + 2] != ["worktree", "add"]:
            continue
        i += 2
        while i < len(tokens):
            token = tokens[i]
            if token == "--":
                i += 1
                break
            if not token.startswith("-"):
                break
            i += 2 if token in ADD_OPTIONS_WITH_VALUE else 1
        path = resolve(git_base, tokens[i]) if i < len(tokens) else None
        if path is not None:
            paths.append(os.path.realpath(path))
    return paths


def main_checkout(cwd: str) -> str | None:
    """The main checkout, never a worktree: `git worktree list` always lists it first."""
    result = subprocess.run(["git", "-C", cwd, "worktree", "list", "--porcelain"], capture_output=True, text=True)
    if result.returncode != 0:
        return None
    first = result.stdout.splitlines()[0]
    return os.path.realpath(first.removeprefix("worktree "))


def pre_tool_use(paths: list[str], cwd: str) -> None:
    main = main_checkout(cwd)
    if main is None:
        return
    allowed = os.path.join(main, ".claude", "worktrees")
    for path in paths:
        if os.path.dirname(path) != allowed:
            print(
                f"BLOCKED: worktrees in this repo go directly under {allowed}/, not {path}. "
                f"Create it with: git worktree add -b <branch> --no-track {allowed}/<name> origin/main",
                file=sys.stderr,
            )
            sys.exit(2)


def post_tool_use(paths: list[str]) -> None:
    notes = []
    for path in paths:
        script = os.path.join(path, "scripts", "setup-worktree.sh")
        if not os.path.isfile(script):
            continue
        result = subprocess.run(["bash", script], capture_output=True, text=True)
        if result.returncode == 0:
            notes.append(f"Set up the worktree at {path} (bun install, .venv symlink). It is ready to use.")
        else:
            tail = "\n".join((result.stdout + result.stderr).splitlines()[-15:])
            notes.append(f"scripts/setup-worktree.sh failed in {path}. Rerun it there. Last output:\n{tail}")
    if notes:
        context = "\n".join(notes)
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": context}}))


def main() -> None:
    event = json.load(sys.stdin)
    command = (event.get("tool_input") or {}).get("command") or ""
    if "worktree" not in command:
        return
    cwd = event.get("cwd") or os.getcwd()
    paths = worktree_add_paths(command, cwd)
    if not paths:
        return
    if event.get("hook_event_name") == "PreToolUse":
        pre_tool_use(paths, cwd)
    elif event.get("hook_event_name") == "PostToolUse":
        post_tool_use(paths)


if __name__ == "__main__":
    main()
