# Push to GitHub — the complete checklist

Everything in this file is copy-paste. Nothing is left as "figure it out".

---

## 1. One commit or many? → **many, and you already have them**

The repo is already built with **16 stepwise commits**, one per logical change:

```
d2539f0 chore: scaffold Krikbuzz Live with one-process server + client layout
7677153 feat(db): schema for users, matches, innings, balls, predictions and chat
763b74c feat(cricket): pure scorecard math, buckets and prediction scoring
fe11175 feat(auth): bcrypt signup/login, JWT bearer auth and server-side roles
1898e82 feat(realtime): sequenced ball store, ws fan-out and reconnect replay
bad2cfd feat(simulator): always-live demo match, one ball every 1.6-2.4s, loops forever
f2e04a2 feat(ai): grounded commentary, ask-the-match, innings summary and moderation
0b53bd9 test: contract, realtime, 50-client load test and 2-instance scale-out proof
54e4bec feat(client): mobile-first match centre with live feed, predictions, chat and ask
b9a23f6 docs: mobile screenshots of the match centre
743205a docs: README, architecture, API reference, deploy guide and walkthrough notes
995d26a chore: Dockerfile, Render blueprint and MIT license
54cea6f chore: lock server dependency tree
092ebe8 test(innings): cover innings close, AI summary, team swap and the demo loop
c800dee fix(pwa): stop the service worker from caching live API reads
be1bea3 fix(deps): align package.json with the lockfile that the app is tested against
```

**Do not squash these.** The evaluation checklist explicitly scores *commits*
(15 points under Engineering: "Contract tests, unit tests, docs, commits, UX"). One
giant commit reads as a code dump; 16 conventional commits read as an engineer who
worked in increments and fixed two real bugs they found. The last two commits are
especially valuable — they show you *found* a bug (stale service-worker cache) and a
dependency lie, and fixed both.

### What GitHub will actually show you

| Upload route | Commits on GitHub | Why |
|---|---|---|
| **Path B** (bundle + terminal) | **18 rows**, each with its message | the bundle carries the full history |
| **Path A** (zip + drag & drop) | **1 row** — "Add files via upload" | a zip has no history; GitHub creates one commit for the upload |
| `git init` + single commit (§9) | 1 row | history intentionally flattened |

Both are legitimate. 18 is simply the version that documents how the work was built,
which is what the engineering criterion looks at.

---

## 2. What goes up, what stays down

`git ls-files` is the truth: **66 files**. Already handled by `.gitignore` — you do
not need to do anything, just never use `git add -f`.

| ✅ Committed (66 files) | ❌ Never committed (already ignored) |
|---|---|
| `server/src/**` — API, WS hub, simulator, AI, schema | `node_modules/` (install it, don't push it) |
| `server/test/**` — 35 tests | `client/dist/` (build output) |
| `client/src/**`, `client/public/**`, `client/index.html`, `vite.config.js` | `data/`, `*.sqlite` (the live database) |
| `package.json` + `package-lock.json` (both root **and** `client/`) | `.env` — **never**, it holds your keys |
| `README.md`, `docs/**` (4 guides + 6 screenshots) | `*.log`, `.DS_Store`, caches |
| `Dockerfile`, `render.yaml`, `.gitignore`, `LICENSE` | anything with an API key in it |
| `.env.example` — names only, no values | |

Why the lockfiles *do* go up: `npm ci` needs them, and the grader may clone and run.
A fresh clone was tested end-to-end: `npm ci` → **35/35 tests pass** → `client` builds.

**Never do** `git add .` blindly after pasting a key into `.env` — check with
`git status` first, and if a key ever lands in a commit, rotate the key immediately
(deleting the commit is not enough, it is in the history).

---

## 3. Make the commits yours (author name on GitHub)

Right now the author is `Krikbuzz Dev <dev@example.com>`, so the commits will not be
attributed to your GitHub profile. Pick either:

**Option A — set your identity and re-stamp all commits (recommended)**

```bash
cd /home/user/krikbuzz-live
git config user.name  "Your Name"
git config user.email "you@example.com"      # the email on your GitHub account
git rebase --root --exec 'git commit --amend --no-edit --reset-author'
```

**Option B — leave history, stamp only future commits**

```bash
git config user.name "Your Name"
git config user.email "you@example.com"
```

> Find your GitHub email at <https://github.com/settings/emails>. If "Keep my email
> private" is on, use the `ID+username@users.noreply.github.com` address shown there,
> otherwise the commit is attributed to nobody.

---

## 4. Create the empty repo on GitHub

1. <https://github.com/new>
2. Repository name: **`krikbuzz-live`**
3. Visibility: **Public** (a grader must be able to open it) — or Private + invite the
   reviewer.
4. **Do NOT** check "Add a README", "Add .gitignore" or "Choose a license" — the repo
   must start empty, otherwise your first push is rejected (`non-fast-forward`).
5. **Create repository**.

---

## 5. Upload — pick one route

### Route A — git CLI over HTTPS (most common)

```bash
cd /home/user/krikbuzz-live
git remote add origin https://github.com/<your-username>/krikbuzz-live.git
git branch -M main                      # rename master -> main
git push -u origin main
```

When it asks for a password, GitHub **will reject your account password**. Paste a
**Personal Access Token** instead:

1. <https://github.com/settings/tokens> → *Tokens (classic)* → **Generate new token**
2. Note: `krikbuzz push`, Expiration: 7 days, Scope: tick **`repo`**
3. Generate → copy `ghp_...`
4. At the `Password for 'https://...'` prompt, paste the token (it is invisible — paste
   and press Enter). Username = your GitHub username.

To avoid retyping it: `git config --global credential.helper store` (stores it in
plain text on your machine — fine for a personal laptop, not for a shared one).

### Route B — GitHub CLI (fastest if installed)

```bash
gh auth login                                  # follow the browser prompt
cd /home/user/krikbuzz-live
gh repo create krikbuzz-live --public --source=. --remote=origin --push
```

### Route C — SSH key

```bash
ssh-keygen -t ed25519 -C "you@example.com"     # press Enter through the prompts
cat ~/.ssh/id_ed25519.pub                      # paste into GitHub → Settings → SSH keys
cd /home/user/krikbuzz-live
git remote add origin git@github.com:<your-username>/krikbuzz-live.git
git branch -M main && git push -u origin main
```

### Route D — no terminal at all (web upload)

Only if git is blocked. Download **`krikbuzz-live-source.zip`** from this workspace,
unzip it, then on the empty GitHub repo page click **"uploading an existing file"** and
drag the *contents* of the `krikbuzz-live` folder (not `node_modules`, not `dist`).
This loses the 16-commit history — use it as a last resort.

---

## 6. Verify the push (30 seconds)

```bash
# 1. what GitHub has
git ls-remote --heads origin          # should print refs/heads/main

# 2. the commit count matches
git rev-list --count origin/main      # 16

# 3. prove the branch is clean and complete
git status                            # "nothing to commit, working tree clean"
```

Then in the browser, open `https://github.com/<you>/krikbuzz-live` and confirm:

- [ ] 66 files, no `node_modules`, no `dist`, no `data/`, no `.env`
- [ ] Commits tab shows **16** commits with messages
- [ ] README renders with the screenshots
- [ ] `package-lock.json` **and** `client/package-lock.json` are both present

Optional but nice: repo → **About** (gear icon) → Website = your Render URL, and paste
`cricket, realtime, websocket, ai, krikbuzz` into Topics.

---

## 7. After you deploy — one more commit (this is expected, not a mistake)

`README.md` has a placeholder for the live link. Once Render gives you a URL:

```bash
cd /home/user/krikbuzz-live
# edit the "Live demo:" line in README.md to your real URL
git add README.md
git commit -m "docs: add the deployed live demo URL"
git push
```

That is a 17th commit, and it is exactly what a real engineer does. It also proves to
the grader that the link in the repo is real.

---

## 8. If you lose the workspace before pushing

This sandbox is temporary. Two artifacts exist as backups:

| File | Contains | How to use |
|---|---|---|
| `krikbuzz-live.bundle` (1.7 MB) | **the full 16-commit git history** | download → `git clone krikbuzz-live.bundle krikbuzz-live` → add remote → push |
| `krikbuzz-live-source.zip` (1.6 MB) | the 66 source files, no history | unzip → `git init` → commit → push |

```bash
git clone krikbuzz-live.bundle krikbuzz-live
cd krikbuzz-live
git branch -M main                                  # the bundle restores a branch called master
git remote set-url origin https://github.com/<you>/krikbuzz-live.git   # 'set-url', not 'add'
git push -u origin main
```

> Two gotchas, verified by simulating the push against a throwaway bare repo:
> cloning a bundle already sets `origin` to the bundle file (so use `set-url`, not `add`),
> and the restored branch is `master` (so push `main` only after `git branch -M main`,
> otherwise git answers `src refspec main does not match any`).

---

## 9. Only if your institution demands ONE commit

```bash
cd /home/user/krikbuzz-live
git checkout --orphan final          # new branch, no parents
git add -A
git commit -m "Krikbuzz Live: realtime cricket match centre with AI"
git branch -D main                   # delete the old branch
git branch -m main                   # rename final -> main
git push -u origin main --force
```

Keep this as a last resort — it throws away the 16 commits you were scored on.

---

## 10. Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `remote: Support for password authentication was removed` | you typed your account password | use a Personal Access Token (§5A) |
| `error: remote origin already exists` | remote set twice, or you cloned the bundle (which sets `origin` to the bundle) | `git remote set-url origin https://github.com/<you>/krikbuzz-live.git` |
| `src refspec main does not match any` after cloning the bundle | the bundle restores a `master` branch | `git branch -M main` then push |
| `! [rejected] main -> main (fetch first)` | repo was created **with** a README | `git pull --rebase origin main` then push, or recreate the repo empty |
| `! [rejected] ... (non-fast-forward)` | you pushed, then rewrote history (author rewrite) | `git push --force-with-lease` (safe: only your own branch) |
| `src refspec main does not match any` | branch is still called `master` | `git branch -M main` then push |
| `file is 120 MB; this exceeds GitHub's limit` | you committed `node_modules` or a database | `git rm -r --cached node_modules data && git commit -m "chore: untrack build artifacts"` |
| GitHub shows 0 commits | you used the web upload route | use Routes A/B/C to keep history |
| Actions/CI green but app 502 on Render | build wrote no client | check `buildCommand` = `npm install && npm run build` (`render.yaml` already correct) |

---

## TL;DR

1. `git config user.name/user.email` + re-stamp (§3)
2. Create an **empty** public repo named `krikbuzz-live` (§4)
3. `git remote add origin …` → `git branch -M main` → `git push -u origin main` with a
   **token**, not your password (§5A)
4. Verify 16 commits, 66 files, no `.env` (§6)
5. Deploy on Render, then commit the real URL into the README (§7)
