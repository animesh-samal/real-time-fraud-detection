---
title: Git and GitHub
part: 1
subtitle: A time machine for code, and a meeting place for the people who write it
minutes: 35
learn: understand commits, branches and merges as a graph of snapshots; use the dozen Git commands that cover daily work; follow the pull request workflow this repository uses; read the repository's layout and .gitignore
---

## The problem Git solves

Imagine five engineers editing the same fraud platform. One changes the feature window from one hour to thirty minutes. Another renames a function the first one depends on. A third breaks the tests on Friday evening and nobody can tell which change did it. Without a system, this is chaos: files named `features_final_v3_REALLY_FINAL.py`, emailed zip files, lost work.

**Git** is that system. It records every version of every file, who changed what and why, lets people work on separate lines of development at the same time, and combines their work safely. **GitHub** is a website that hosts Git repositories and adds collaboration features on top: pull requests, code review, issues, and GitHub Actions (Chapter 23).

## A little history

Until 2005, the Linux kernel was developed using a commercial version control tool called BitKeeper. When the free licence was withdrawn, Linus Torvalds (yes, the Linux one) wrote his own replacement in about two weeks. He wanted it to be fast, distributed (every developer has the full history, no central server required) and hard to corrupt. He called it Git. Today almost all software in the world is stored in Git.

## Commits: snapshots, not diffs

The central idea in Git is the **commit**: a snapshot of every tracked file at one moment, plus a message explaining the change, an author, a time, and a pointer to the previous commit (its **parent**).

Because each commit points to its parent, the history forms a chain. Because commits can have two parents (when lines of work are combined), the history is really a **graph**. Learning to see that graph is the key to understanding Git.

Each commit has an ID, a long hexadecimal **hash** like `6c104738a1...`, computed from its contents. Change one byte anywhere in history and every later hash changes, which is why Git history is so hard to tamper with silently. You usually refer to commits by the first seven characters: `6c10473`.

:::figure Three areas: where your changes live
<svg viewBox="0 0 720 200" width="720">
<g font-family="Inter, sans-serif">
<rect x="20" y="40" width="190" height="110" rx="14" fill="#fef3c7" stroke="#d97706" stroke-width="2"/>
<text x="115" y="72" text-anchor="middle" font-size="15" font-weight="700" fill="#92400e">Working directory</text>
<text x="115" y="96" text-anchor="middle" font-size="12" fill="#92400e">the files you edit</text>
<rect x="265" y="40" width="190" height="110" rx="14" fill="#e0f2fe" stroke="#0284c7" stroke-width="2"/>
<text x="360" y="72" text-anchor="middle" font-size="15" font-weight="700" fill="#075985">Staging area</text>
<text x="360" y="96" text-anchor="middle" font-size="12" fill="#075985">what goes in the next commit</text>
<rect x="510" y="40" width="190" height="110" rx="14" fill="#dcfce7" stroke="#059669" stroke-width="2"/>
<text x="605" y="72" text-anchor="middle" font-size="15" font-weight="700" fill="#065f46">Repository</text>
<text x="605" y="96" text-anchor="middle" font-size="12" fill="#065f46">committed history (.git)</text>
<g stroke="#64748b" stroke-width="2.5"><path d="M212 125 H262"/><path d="M457 125 H507"/></g>
<text x="237" y="170" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="12" fill="#334155">git add</text>
<text x="482" y="170" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="12" fill="#334155">git commit</text>
</g>
</svg>
:::

Git keeps your changes in three places. You edit files in the **working directory**. You choose which changes go into the next commit by **staging** them with `git add`. Then `git commit` records a snapshot of what is staged. This two-step dance feels odd at first, but it lets you commit a clean, focused change even when you have edited several unrelated things.

## Branches: movable labels

A **branch** is not a copy of the code. It is just a **label that points at a commit**, and it moves forward automatically when you commit on it. `main` is a branch. When you create `feature/shorter-window`, you create a second label at the same commit. Commit on it, and only that label moves. `HEAD` is a special pointer meaning "the branch you are on right now".

When the work is done, you **merge** the branch back: Git creates a merge commit with two parents, combining both lines of work. If both branches changed the same lines differently, Git stops and asks you to resolve the **conflict** by editing the file by hand.

Play with the graph below. Make commits, create a branch, switch between branches, and merge. Watch how the labels move.

[[sim:git]]

## The commands you will actually use

| Command | What it does |
|---|---|
| `git clone <url>` | download a repository with its full history |
| `git status` | what has changed, what is staged, which branch you are on |
| `git diff` | show unstaged changes line by line (`--staged` for staged ones) |
| `git add <file>` | stage a file's changes (`git add -p` to pick pieces interactively) |
| `git commit -m "message"` | record a snapshot of what is staged |
| `git log --oneline --graph` | show history as a graph |
| `git switch -c <branch>` | create a branch and move to it |
| `git switch <branch>` | move to an existing branch |
| `git pull` | fetch others' commits and merge them into your branch |
| `git push -u origin <branch>` | upload your branch to GitHub |
| `git restore <file>` | throw away uncommitted changes to a file |
| `git stash` | put uncommitted changes aside temporarily |

:::try Explore this repository's history
In your clone of the platform:

```bash
git log --oneline --graph --all     # the whole graph
git show --stat 164da24             # one commit: message and the files it touched
git log --follow -p src/fraud/features.py | less   # every change ever made to one file
git blame src/fraud/serving/app.py | head -30      # who last changed each line
```

Now make a throwaway experiment safely:

```bash
git switch -c experiment/rate
sed -i 's/RATE: ${PRODUCER_RATE:-200}/RATE: ${PRODUCER_RATE:-50}/' docker-compose.yml   # on macOS: sed -i ''
git diff
git commit -am "Lower default producer rate"
git switch main          # your change disappears from the files...
git switch experiment/rate   # ...and comes back
```

When you are done: `git switch main && git branch -D experiment/rate`.
:::

## Remotes, GitHub and pull requests

Your clone knows where it came from: a **remote** called `origin`, pointing at GitHub. `git push` sends your commits there; `git pull` brings others' commits back.

Professional teams rarely push straight to `main`. Instead:

1. Create a branch for one piece of work.
2. Commit, push the branch to GitHub.
3. Open a **pull request** (PR): a proposal to merge your branch into `main`, with a description of what and why.
4. Automated checks run (our CI pipeline: lint, tests, image builds; Chapter 23). Teammates review the code and comment.
5. When it is approved and green, the PR is merged.

This book itself arrived in the repository through a pull request.

:::deep Merge, squash and rebase
There are three common ways to land a PR. A **merge commit** keeps every commit and adds a commit with two parents. A **squash merge** combines the PR's commits into one tidy commit on `main`. A **rebase** replays your commits on top of the latest `main` as if you had started from there, giving a straight-line history. All three are fine; teams pick one for consistency. The one rule: never rebase commits that other people have already pulled, because rebasing rewrites hashes and their history will no longer match yours.
:::

## What not to commit: .gitignore

Some files should never be in Git: generated files, large data, secrets. A file called `.gitignore` lists patterns Git should ignore. This repository ignores, among others:

```text file=.gitignore
__pycache__/
data/
artifacts/
mlruns/
mlflow.db
loadtest/payloads.json
```

`__pycache__/` holds Python's compiled bytecode, regenerated automatically. `data/` is where the generated datasets go (one million rows is far too big for Git), and `loadtest/payloads.json` is generated before each load test. `artifacts/` and `mlruns/` hold trained models and MLflow's local data. Models belong in a model registry (Chapter 16), not in Git.

:::warn Never commit secrets
Passwords, API keys and tokens must never go into a repository, not even a private one, and not even "just for a minute": once pushed, they live in history forever. This project reads secrets like `MLFLOW_TRACKING_URI` from GitHub's encrypted **secrets** store at runtime instead (Chapter 23). If you ever commit a secret by mistake, assume it is compromised and rotate it.
:::

## A tour of the repository

Now that you can navigate a repository, here is the map of this one. Each folder corresponds to a part of this book.

| Path | What lives there | Chapter |
|---|---|---|
| `src/fraud/features.py` | feature definitions, online and offline | 14 |
| `src/fraud/paysim.py` | data loader and synthetic data generator | 8 |
| `src/fraud/producer.py` | replays transactions into Kafka | 10 |
| `src/fraud/streaming/` | the Spark job and its Redis writer | 11, 12 |
| `src/fraud/training/` | training, evaluation, model promotion | 15, 16 |
| `src/fraud/serving/` | the FastAPI service, model store, metrics, Kafka bridge | 17, 18, 22 |
| `tests/` | unit tests run by pytest | 6 |
| `docker/`, `docker-compose.yml` | container images and the local stack | 20 |
| `k8s/`, `scripts/kind-up.sh` | Kubernetes manifests and cluster setup | 21 |
| `monitoring/` | Prometheus config, Grafana dashboard | 22 |
| `loadtest/` | k6 load test | 19 |
| `.github/workflows/ci.yml` | the CI pipeline | 23 |
| `docs/` | this book | |

## Writing good commit messages

A commit message is a letter to a future engineer, often yourself in six months. A good one has a short summary line in the imperative mood ("Add shadow scoring to the API", not "added stuff"), a blank line, then a few sentences on *why* the change was made, if that is not obvious. Look at this repository's history with `git log` for examples.

## Summary

- Git stores history as a graph of commit snapshots, each identified by a hash.
- Changes move from working directory to staging area (`git add`) to repository (`git commit`).
- A branch is a movable label on a commit; merging combines lines of work.
- On GitHub, work arrives through pull requests, checked by CI and reviewed by people.
- `.gitignore` keeps generated files, data and models out of Git. Secrets never go into Git.

## Watch

[[video:hwP7WQkmECE|Git Explained in 100 Seconds|Fireship|English|2 min]]
[[video:apGV9Kg7ics|Complete Git and GitHub Tutorial|Kunal Kushwaha|English|1 h 20 min]]
[[video:Ez8F0nW6S-w|Complete Git and GitHub Tutorial for Beginners|Apna College|Hindi|1 h]]

## Certification

[[cert:GitHub Foundations|GitHub|https://docs.github.com/en/get-started/showcase-your-expertise-with-github-certifications/about-github-certifications|The entry certificate in GitHub's programme; covers repositories, collaboration and pull requests.]]

## Exercises

:::exercise Labels, not copies
You are on `main` at commit C3. You run `git switch -c feature` and make two commits, F1 and F2. Where do the labels `main`, `feature` and `HEAD` point now?
???
`main` still points at C3; it has not moved because you did not commit on it. `feature` points at F2. `HEAD` points at `feature` (and through it at F2). Creating the branch copied no files; it only added a label.
:::

:::exercise Two kinds of undo
What is the difference between `git restore features.py` and `git revert <hash>`?
???
`git restore` throws away *uncommitted* changes in your working directory; it does not touch history (and the lost edits cannot be recovered). `git revert <hash>` creates a *new commit* that undoes an earlier commit's changes, leaving history intact. Revert is the safe way to undo something that has already been pushed and shared.
:::

:::exercise Why not commit the parquet file?
The training data is generated by `python -m fraud.paysim --rows 1000000`. It is written to `data/`, which is in `.gitignore`. Give two reasons it should not be committed.
???
First, size: a million rows is tens of megabytes; every version would bloat the repository's history forever, and every clone would download it. Second, it is reproducible: the generator is deterministic for a given seed, so the code *is* the data. Commit the recipe, not the output. (Large datasets that cannot be regenerated belong in object storage or a data versioning tool, not in Git.)
:::

:::exercise Read a real commit
Run `git show --stat HEAD~1` in your clone. What does `HEAD~1` mean, and what does `--stat` change about the output?
???
`HEAD~1` means "the first parent of the commit `HEAD` points at", that is, one commit back. `~2` would be two back. `--stat` replaces the full line-by-line diff with a summary: which files changed and how many lines were added and removed in each.
:::
