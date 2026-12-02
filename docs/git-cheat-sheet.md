# Git Command Cheat Sheet

> Last verified: **2026-12-01** against commit `decfe04` (`dev`).

> Current practice: tickets primarily use the Notion `TSK-XX` prefix (alongside legacy `SC-XX` and audit/issue `GH-XXX` / `AUD-XXX` / `SEC-XX` references). Ordinary task branches start from `origin/dev` and target `dev` via Pull Request. Protected-branch rulesets (`CI Check (dev)` and `CI Check (staging & main)`) block direct pushes to `dev`, `staging`, and `main`.

A reference guide for developers on the Microgenesis Supply Chain team. Use this cheat sheet for daily branch management, rebasing, PR promotion, and troubleshooting.

> [!IMPORTANT] Core rules for the team
> - **Never push directly to `dev`, `staging`, or `main`** (and never pass `--admin` to `gh pr merge`). All changes go through Pull Requests.
> - **Enable local commit hooks once:** Run `git config core.hooksPath .githooks` after cloning. Never include `Co-Authored-By:` AI trailers or `Generated with ...` footers in commit messages or PR descriptions.
> - **Update `dev` only with a clean worktree:** Use `git pull --ff-only` while on `dev`.
> - **Never run `git pull` on a task branch:** Sync it with `git fetch origin && git rebase origin/dev`.
> - **If you have uncommitted edits:** Always stash first (`git stash`), fetch and rebase, then restore (`git stash pop`).

---

## Branch Naming Conventions

| Type | Pattern | Purpose |
| :--- | :--- | :--- |
| Feature | `feature/<subsystem>-TSK-XX-<description>` | New feature work |
| Bug fix | `fix/<subsystem>-TSK-XX-<description>` | Routine bug fixes |
| Hotfix | `hotfix/<subsystem>-TSK-XX-<description>` | Urgent production fixes branched from `main` |
| Refactor | `refactor/<subsystem>-TSK-XX-<description>` | Behavior-preserving code cleanup |
| Docs | `docs/<subsystem>-<description>` (or `docs/<description>`) | Documentation updates |
| Chore | `chore/<description>` | Build, CI, dependencies, tooling |
| Promotion | `release/dev-to-staging-YYYY-MM-DD` / `release/staging-to-main-YYYY-MM-DD` | Scheduled promotion PRs |

Subsystems: `client`, `server`, `api`, `db`, `admin` (plus `repo` for cross-workspace chores/docs).

---

## Daily development cycle

```text
1. Update dev:     git switch dev && git pull --ff-only
2. Start task:     git switch -c feature/<subsystem>-TSK-XX-<topic>
3. Inspect edits:  git status && git diff
4. Save progress:  git add <file> && git commit -m "<type>(<subsystem>): <message> (TSK-XX)"
5. Sync upstream:  git fetch origin && git rebase origin/dev
6. Push branch:    git push -u origin <branch-name>
```

---

## 1. Starting a new task

### Create and switch to a new branch
For ordinary work, branch from the latest `dev`:
```bash
git switch dev
git pull --ff-only
git switch -c feature/<subsystem>-TSK-XX-<description>
```
*Example:*
```bash
git switch -c feature/client-TSK-14-delivery-manifest
```

*Shortcut (branch directly off fresh `origin/dev` without switching to local `dev`):*
```bash
git fetch origin
git switch -c feature/<subsystem>-TSK-XX-<description> origin/dev
```

### Switch between existing branches
```bash
git switch dev
git switch feature/client-TSK-14-delivery-manifest
```

---

## 2. Inspecting your work

### Check working tree status
Shows modified files, staged files, and untracked files:
```bash
git status
```

### Review unstaged changes
Shows line-by-line diffs before staging:
```bash
git diff
```

### Review staged changes
Shows what will be included in your next commit:
```bash
git diff --staged
```

### View recent commits
Shows a compact, clean commit history:
```bash
git log --oneline -n 5
```

---

## 3. Saving and shelving progress

### Stage files
Stage specific files or directories:
```bash
git add client/src/components/
```
Stage all modified files:
```bash
git add -A
```

### Commit changes

#### Message format
```text
<type>(<subsystem>): <imperative description> (TSK-XX)
```
*(Use `TSK-XX` for Notion tickets, or `GH-XXX` / `AUD-XXX` / `SEC-XX` / `SC-XX` when applicable. Ticket ID can be omitted for repo-wide chores or docs. Do **not** include any AI attribution trailers or footers — `.githooks/commit-msg` and `.claude/settings.json` enforce this.)*

#### Allowed types
| Type | Description |
| :--- | :--- |
| `feat` | New feature or capability |
| `fix` | Routine bug fix |
| `hotfix` | Critical urgent production bug fix |
| `refactor` | Code modification without altering behavior or fixing bugs |
| `docs` | Documentation only changes |
| `chore` | Build processes, dependencies, tooling updates |
| `test` | Adding or correcting tests |

#### Allowed subsystems (scopes)
- `client`: Frontend React application (`client/`)
- `server`: Backend Express service (`server/`)
- `api`: API routes, endpoints, and request contracts
- `db`: Database schema, Prisma migrations, seed files
- `admin`: Admin panel, RBAC permissions

#### Examples
```bash
# Feature commit
git commit -m "feat(client): add offline support to delivery form (TSK-14)"

# Critical production hotfix
git commit -m "hotfix(server): fix null check on auth token verification (TSK-42)"

# Routine bug fix
git commit -m "fix(db): correct foreign key cascade on delivery deletion (TSK-29)"

# Documentation update
git commit -m "docs: update git cheat sheet with hotfix and commit conventions"

# Chore
git commit -m "chore(server): update dependencies"
```

### Stash work in progress
Temporarily shelf uncommitted edits to switch branches or test something:
```bash
# Save active edits to stash
git stash

# Restore stashed edits later
git stash pop

# View current stash list
git stash list
```

---

## 4. Syncing with teammates (rebasing on dev)

Whenever a teammate merges a PR to `dev`, update your task branch to avoid divergence:

```bash
# 1. Download newest commits without touching your files
git fetch origin

# 2. Replay your task-branch commits on top of newest dev
git rebase origin/dev
```

### If conflicts occur
Git pauses the rebase and marks conflicting files:
1. Open conflicting files and remove conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`).
2. Stage the resolved files:
   ```bash
   git add <resolved-file>
   ```
3. Continue the rebase (do not run `git commit`):
   ```bash
   git rebase --continue
   ```

### Emergency abort (safety net)
If a rebase goes wrong or gets confusing, return to the exact state before rebasing:
```bash
git rebase --abort
```

---

## 5. Pushing to GitHub

### First push of a new branch
Sets up remote tracking (`-u`):
```bash
git push -u origin <your-branch-name>
```

### Pushing after a rebase
Because rebase recalculates commit hashes, regular `git push` will be rejected. Use `--force-with-lease`:
```bash
git push --force-with-lease origin <your-branch-name>
```
> [!CAUTION] Prohibited command
> Never run `git push --force` or `--force-with-lease` on `dev`, `staging`, or `main`, and never push directly to those protected branches.

### Opening Pull Requests & CI Auto-Merge

For normal tasks targeting `dev` after local verification (`tsc --noEmit`, `test:client`, `test:server`):
```bash
gh pr create --base dev --head <your-branch-name> --title "<type>(<subsystem>): <summary>" --body "..."
gh pr merge --auto --squash --delete-branch
```
`CI Check (dev)` holds auto-merge until `Lint, Validate & Build` and `Playwright E2E Tests` both pass. For promotion PRs to `staging` or `main` (`release/dev-to-staging-YYYY-MM-DD`, cut from `origin/staging` when `staging` has squashed release history — see [HANDOVER.md](./HANDOVER.md#5-branching-promotion--release-rules)), leave the PR open without `--auto` so CI and the required approving review (`CI Check (staging & main)`) complete first. Never pass `--admin` to `gh pr merge`.

---

## 6. Hotfix workflow

Use a `hotfix/` branch when a **critical bug in production** must be patched immediately — without waiting for the normal feature cycle.

> [!IMPORTANT] Hotfix rules
> - Always branch **from `main`**, not from `dev` or a feature branch.
> - Merge back into **both `main` and `dev`** once the fix is verified.
> - Tag `main` after merging so the release is traceable.

### Branch naming
```text
hotfix/<subsystem>-TSK-XX-<short-description>
```
*Example:*
```bash
hotfix/server-TSK-42-fix-auth-token-expiry
```

### Step-by-step hotfix process

```bash
# 1. Make sure main is up to date
git switch main
git pull --ff-only

# 2. Cut a hotfix branch directly from main
git switch -c hotfix/<subsystem>-TSK-XX-<description>

# 3. Make the minimal fix, commit with hotfix type
git add <file>
git commit -m "hotfix(<subsystem>): <what was broken and how it's fixed> (TSK-XX)"

# 4. Push and open a PR targeting main
git push -u origin hotfix/<subsystem>-TSK-XX-<description>
```

### After the PR is merged to main

```bash
# 1. Pull the merged fix
git switch main
git pull --ff-only

# 2. Tag the release so it's traceable
git tag -a v<X.Y.Z>-hotfix -m "Hotfix TSK-XX: <short description>"
git push origin v<X.Y.Z>-hotfix

# 3. Open a forward-port PR into dev (do not push directly to dev)
git switch -c chore/backport-hotfix-TSK-XX origin/dev
git cherry-pick <hotfix-commit-sha>
git push -u origin chore/backport-hotfix-TSK-XX
gh pr create --base dev --head chore/backport-hotfix-TSK-XX --title "chore: forward-port hotfix TSK-XX into dev"

# 4. Clean up local branches
git switch dev
git branch -d hotfix/<subsystem>-TSK-XX-<description>
git fetch --prune
```

> [!TIP] Keep hotfixes small
> A hotfix should touch the **minimum number of files** necessary. If you need to refactor while in there, open a separate feature branch after the hotfix lands.

---

## 7. Fixing mistakes

### Discard uncommitted changes in a file
Reverts a modified file back to the last commit:
```bash
git restore <file-path>
```

### Unstage a file
Keeps your edits in the file but removes it from the staging area:
```bash
git restore --staged <file-path>
```

### Modify the last commit
Add forgotten files or edit the commit message without creating a new commit:
```bash
git add <forgotten-file>
git commit --amend --no-edit
```

### Undo the last commit but keep edits
Moves your changes back into the staging area:
```bash
git reset --soft HEAD~1
```

### Completely discard the last commit and all changes
Permanently erases the commit and resets files:
```bash
git reset --hard HEAD~1
```

---

## 8. Common troubleshooting scenarios

### Scenario A: Your push to a branch is rejected because the remote moved ahead
```text
! [rejected] <your-branch> -> <your-branch> (non-fast-forward)
```
**Fix:** For `dev` with a clean working tree, pull fast-forward (`git pull --ff-only`). For your own rebased task branch, push with lease (`git push --force-with-lease origin <your-branch>`). Never push directly to `dev`, `staging`, or `main`.

### Scenario B: You accidentally committed directly on `dev` (or `main`) instead of a feature branch
```bash
# 1. Create a new branch with your commit intact
git branch feature/<subsystem>-TSK-XX-<topic>

# 2. Reset local protected branch back to origin
git reset --hard origin/dev   # or origin/main

# 3. Switch to your new branch and continue working
git switch feature/<subsystem>-TSK-XX-<topic>
```

### Scenario C: You have uncommitted edits and need to sync with dev
```bash
# 1. Shelve your uncommitted work
git stash

# 2. Download newest commits
git fetch origin

# 3. Replay your branch commits on top of dev
git rebase origin/dev

# 4. Restore your uncommitted edits
git stash pop
```

### Scenario D: You want to checkout and test a teammate's branch
```bash
# 1. Download all remote branch references
git fetch origin

# 2. Switch directly to their branch (Git sets up tracking automatically)
git switch <teammate-branch-name>
```

### Scenario E: Cleaning up branches after your PR is merged
```bash
# 1. Switch back to dev and get the merged code
git switch dev
git pull --ff-only

# 2. Delete your local feature branch
git branch -d feature/<subsystem>-TSK-XX-<topic>

# 3. Clean up deleted remote tracking branches
git fetch --prune
```
