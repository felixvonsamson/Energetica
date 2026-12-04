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
SEPARATORS = {"&&", "||", ";", "|", "&", "(", ")"}


def split_segments(command: str) -> list[list[str]]:
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    segments, current = [], []
    for token in lexer:
        if token in SEPARATORS:
            segments.append(current)
            current = []
        else:
            current.append(token)
    segments.append(current)
    return [s for s in segments if s]


def worktree_add_paths(command: str, cwd: str) -> list[str]:
    """Absolute path of every worktree the command adds, in order."""
    try:
        segments = split_segments(command)
    except ValueError:
        return []
    paths = []
    base = cwd
    for tokens in segments:
        if tokens[0] == "cd" and len(tokens) == 2:
            base = os.path.join(base, os.path.expanduser(tokens[1]))
            continue
        if tokens[0] != "git":
            continue
        i, git_base = 1, base
        while i < len(tokens) and tokens[i].startswith("-"):
            if tokens[i] == "-C" and i + 1 < len(tokens):
                git_base = os.path.join(git_base, os.path.expanduser(tokens[i + 1]))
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
        if i < len(tokens) and "$" not in tokens[i]:
            paths.append(os.path.realpath(os.path.join(git_base, os.path.expanduser(tokens[i]))))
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
