# Worktrees

A git worktree is a second checkout of the repository, on its own branch, in its own folder. It
lets you work on several branches at once without stashing or switching branches. This repo keeps
every worktree directly under `.claude/worktrees/` in the main checkout. Git ignores that folder,
and VS Code's Source Control tab lists every worktree, wherever it is.

## Creating one

From the main checkout:

```bash
git worktree add -b <branch> --no-track .claude/worktrees/<name> origin/main
bash .claude/worktrees/<name>/scripts/setup-worktree.sh
```

`--no-track` stops the new branch from tracking `origin/main`, so a later `git push -u` sets
its real upstream. The setup script runs `bun install` and links the main checkout's `.venv`
into the worktree, so the backend runs without a second Python install.

Run the setup script before you run anything else in the worktree. Without it, the frontend has
no dependencies and the backend has no Python environment.

To look at an older commit without a branch, use `--detach` in place of `-b <branch>`:

```bash
git worktree add --detach .claude/worktrees/<name> <commit>
```

## Removing one

```bash
git worktree remove .claude/worktrees/<name>
git branch -d <branch>
```

`git worktree remove` refuses a worktree with uncommitted changes, and `git branch -d` refuses a
branch that isn't merged. Stop any dev server running from the worktree first.

## Claude Code

The shared Claude Code settings (`.claude/settings.json`) run `.claude/hooks/worktree-add.py`
around every `git worktree add` an agent runs. Beforehand, it refuses a worktree outside
`.claude/worktrees/`. Afterwards, it runs `setup-worktree.sh` in the new worktree, so agents
don't need to run that step themselves.
