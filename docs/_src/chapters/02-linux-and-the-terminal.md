---
title: Linux and the Terminal
part: 1
subtitle: Talking to a computer in sentences instead of clicks
minutes: 40
learn: understand what an operating system, a kernel and a shell are; move around a file system and read files from the command line; use pipes, environment variables and exit codes, the three ideas every script in this repo depends on; read the platform's own shell script line by line
---

## Why start here?

Every component of the fraud platform runs on Linux. The Docker containers are tiny Linux systems. The Kubernetes nodes are Linux machines. The GitHub Actions runners are Linux virtual machines. Even when you run Docker Desktop on a Mac or Windows laptop, it quietly starts a Linux virtual machine underneath.

So the most useful skill you can have before touching Kafka or Spark is being comfortable in a Linux terminal. The good news: you need perhaps thirty commands and three ideas. This chapter gives you both.

## Where Linux came from

In 1969, at Bell Labs in New Jersey, Ken Thompson and Dennis Ritchie built an operating system called **Unix**. Its design was unusually simple: everything is a file, small programs each do one thing well, and programs can be chained together. Unix became the operating system of universities and companies for decades.

In 1991, a 21-year-old Finnish student, **Linus Torvalds**, posted a message saying he was writing a free Unix-like "kernel" as a hobby, "won't be big and professional". Combined with the free tools of the GNU project, his kernel became **Linux**. Today Linux runs almost every server on the internet, every Android phone, and all of the world's 500 fastest supercomputers.

:::note What is an operating system, a kernel, a shell?
An **operating system** is the software that manages the hardware and lets programs share it. Its core is the **kernel**: the part that schedules programs on the CPU, gives them memory, and talks to disks and networks. A **shell** is a program that reads commands you type and asks the kernel to run them. The **terminal** is the window you type into. On Linux the usual shell is **Bash**; on macOS it is **zsh**, which accepts almost the same commands.
:::

## The file system: a tree

Linux stores everything in one tree of folders (called **directories**), starting at the **root**, written `/`.

:::figure The parts of the Linux tree you will meet in this book
<svg viewBox="0 0 720 250" width="720">
<g font-family="JetBrains Mono, monospace" font-size="14">
<rect x="310" y="10" width="100" height="34" rx="8" fill="#4f46e5"/><text x="360" y="32" text-anchor="middle" fill="#fff">/</text>
<g stroke="#94a3b8" stroke-width="2" fill="none"><path d="M360 44v20H70v20M360 64h-140v20M360 64v20M360 64h150v20M360 64h290v20"/></g>
<rect x="20" y="84" width="100" height="34" rx="8" fill="#e0e7ff"/><text x="70" y="106" text-anchor="middle" fill="#312e81">/home</text>
<rect x="170" y="84" width="100" height="34" rx="8" fill="#ccfbf1"/><text x="220" y="106" text-anchor="middle" fill="#134e4a">/etc</text>
<rect x="310" y="84" width="100" height="34" rx="8" fill="#fef3c7"/><text x="360" y="106" text-anchor="middle" fill="#78350f">/tmp</text>
<rect x="460" y="84" width="100" height="34" rx="8" fill="#ffe4e6"/><text x="510" y="106" text-anchor="middle" fill="#881337">/opt</text>
<rect x="600" y="84" width="100" height="34" rx="8" fill="#e0f2fe"/><text x="650" y="106" text-anchor="middle" fill="#0c4a6e">/app</text>
</g>
<g font-family="Inter, sans-serif" font-size="12" fill="#475569" text-anchor="middle">
<text x="70" y="140">your files</text><text x="70" y="156">/home/priya</text>
<text x="220" y="140">configuration</text><text x="220" y="156">/etc/prometheus/...</text>
<text x="360" y="140">temporary files</text><text x="360" y="156">/tmp/prometheus</text>
<text x="510" y="140">add-on software</text><text x="510" y="156">/opt/spark/bin</text>
<text x="650" y="140">our containers'</text><text x="650" y="156">working dir</text>
</g>
<text x="360" y="210" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" fill="#334155">Every path in the platform's Dockerfiles and YAML files points somewhere in this tree.</text>
</svg>
:::

A **path** names a place in the tree. An **absolute path** starts at the root: `/opt/spark/bin/spark-submit`. A **relative path** starts from wherever you are now: `src/fraud/features.py`. Two special names help you move around: `.` means "here" and `..` means "one level up". `~` is a shortcut for your home directory.

## Your first thirty commands

Open a terminal. On macOS, use the Terminal app; on Windows, open "Ubuntu" from the Start menu after installing WSL; on Linux you already know where it is. You will see a **prompt**, something like `priya@laptop:~$`. Type a command and press Enter.

| Command | What it does | Example from this project |
|---|---|---|
| `pwd` | print working directory: where am I? | `pwd` |
| `ls` | list files (`-l` for details, `-a` to include hidden files) | `ls -la src/fraud` |
| `cd` | change directory | `cd real-time-fraud-detection` |
| `cat` | print a whole file | `cat pyproject.toml` |
| `less` | read a long file page by page (`q` quits) | `less src/fraud/paysim.py` |
| `head` / `tail` | first or last lines (`tail -f` keeps following) | `head -20 README.md` |
| `grep` | search text for a pattern | `grep -n "WINDOWS" src/fraud/features.py` |
| `find` | find files by name | `find . -name "*.yaml"` |
| `wc -l` | count lines | `wc -l src/fraud/*.py` |
| `mkdir -p` | make directories (and parents) | `mkdir -p data` |
| `cp`, `mv`, `rm` | copy, move or rename, delete | `rm -r artifacts` |
| `echo` | print text | `echo hello` |
| `which` | where is this program? | `which python3` |
| `ps`, `top` | list running processes | `ps aux` |
| `kill` | ask a process to stop | `kill 4123` |
| `curl` | make an HTTP request | `curl localhost:8000/healthz` |
| `chmod +x` | make a file executable | `chmod +x scripts/kind-up.sh` |
| `man` | the manual for a command | `man grep` |

:::warn rm has no undo
There is no recycle bin in the terminal. `rm -rf something` deletes `something` and everything inside it, immediately and permanently. Read the command twice before pressing Enter.
:::

Commands take **arguments** (the things to act on) and **options** or **flags** (how to act), usually starting with `-` or `--`. In `ls -la src`, `-la` is two flags (`-l` long format, `-a` all files) and `src` is the argument.

## Practise in a safe terminal

Below is a pretend terminal that contains a slice of this repository. Nothing you type can break anything. Try `ls`, `cd src/fraud`, `cat features.py`, `grep Window features.py`, `echo $KAFKA_BOOTSTRAP`, `export RATE=50`, and `env`. Type `help` for the list.

[[sim:terminal]]

## Three ideas that make the terminal powerful

### Idea 1: pipes

Unix programs are small, and the **pipe** `|` connects them: the output of the left program becomes the input of the right one.

```bash
grep -rn "os.getenv" src | wc -l
```

Read it left to right: *search every file under `src` for `os.getenv`, then count the lines found.* The answer is how many settings the Python code reads from its environment. Neither program knows about the other. This "small tools joined by pipes" idea is the ancestor of every data pipeline in this book, including Kafka.

Two related tricks: `>` sends output into a file (replacing it), `>>` appends to a file.

```bash
docker compose logs scoring > scoring.log
```

### Idea 2: environment variables

Every running program carries a small dictionary of named text values called **environment variables**. You can see yours with `env`, read one with `echo $HOME`, and set one with `export NAME=value`.

This matters enormously for the platform, because **every service is configured through environment variables**. Look at the producer:

```python file=src/fraud/producer.py
p.add_argument("--bootstrap", default=os.getenv("KAFKA_BOOTSTRAP", "localhost:19092"))
p.add_argument("--rate", type=float, default=float(os.getenv("RATE", "500")), help="Events per second, 0 = max.")
```

`os.getenv("KAFKA_BOOTSTRAP", "localhost:19092")` means "read the environment variable `KAFKA_BOOTSTRAP`; if it is not set, use `localhost:19092`." On your laptop, outside Docker, the default works. Inside Docker Compose, the file `docker-compose.yml` sets `KAFKA_BOOTSTRAP: redpanda:9092`, and in Kubernetes a ConfigMap sets the same. **The code never changes; only the environment does.** This rule has a name, the "config in the environment" principle from the *Twelve-Factor App* guidelines, and you will see it everywhere in professional systems.

:::python os.getenv and default values
`os` is a module from Python's standard library for talking to the operating system. `os.getenv(name, default)` returns the value as a **string**, or `default` if it is missing. That is why the code wraps it: `float(os.getenv("RATE", "500"))` turns the text `"500"` into the number `500.0`. A common beginner bug is forgetting that environment variables are always text: `os.getenv("LOOP") == True` is never true, which is why the producer compares `os.getenv("LOOP", "false").lower() == "true"`.
:::

### Idea 3: exit codes

When a program finishes, it returns a number to the shell called its **exit code**. Zero means success; anything else means failure. You can see the last one with `echo $?`.

Exit codes are how machines know whether something worked. Docker Compose uses the trainer's exit code to decide whether the scoring service may start (`condition: service_completed_successfully`). GitHub Actions stops a pipeline when a test command exits with a non-zero code. And our training script deliberately fails if the model is not good enough:

```python file=src/fraud/training/train.py
if result.precision_at_recall < args.min_precision:
    raise SystemExit(
        f"precision@{args.target_recall:.0%} recall {result.precision_at_recall:.3f} "
        f"< required {args.min_precision}"
    )
```

`raise SystemExit("message")` prints the message and ends the program with exit code 1. That single line is a **quality gate**: a bad model makes the CI pipeline go red.

## Processes, ports and signals

A **process** is a running program. Each has a number, its **PID**. `ps aux` lists them all; `top` (or the friendlier `htop`) shows them live.

Programs that serve requests **listen on a port**, a number from 1 to 65535 that identifies one service on a machine. The scoring API listens on port 8000, Grafana on 3000, Redis on 6379. Chapter 3 covers ports properly.

When you press Ctrl+C, the shell sends the process a **signal** called `SIGINT`, a polite request to stop. `kill <pid>` sends `SIGTERM`, another polite request. `kill -9 <pid>` sends `SIGKILL`, which the process cannot refuse. Kubernetes uses exactly this sequence when it stops a container: `SIGTERM` first, then `SIGKILL` after a grace period. Well-written services, like our FastAPI app with its shutdown code, clean up when they receive `SIGTERM`.

## Reading the platform's shell script

Shell commands can be saved in a file and run as a **script**. Our repository has one: `scripts/kind-up.sh`, which creates a local Kubernetes cluster and deploys everything. Here are its interesting lines.

```bash file=scripts/kind-up.sh
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

CLUSTER=fraud
IMAGES=(fraud-serving fraud-training fraud-producer fraud-spark fraud-mlflow)

kind get clusters | grep -qx "$CLUSTER" || kind create cluster --config k8s/kind-config.yaml
...
for img in "${IMAGES[@]}"; do kind load docker-image "$img:dev" --name "$CLUSTER"; done
```

Line by line:

- `#!/usr/bin/env bash` is the **shebang**. When you run `./scripts/kind-up.sh`, the kernel reads this first line to learn which interpreter should run the file: "find `bash` on the PATH and use it".
- `set -euo pipefail` makes the script strict. `-e`: stop at the first command that fails. `-u`: treat a typo in a variable name as an error instead of silently using an empty string. `-o pipefail`: if any command in a pipe fails, the whole pipe fails. Put this line at the top of every script you write; it turns silent bugs into loud ones.
- `cd "$(dirname "$0")/.."`: `$0` is the script's own path; `dirname` strips the file name; `$( ... )` runs a command and pastes its output in place. Together: "go to the folder above the one this script lives in", the repository root, so the script works from anywhere.
- `CLUSTER=fraud` sets a shell variable. No spaces around `=`, ever: `CLUSTER = fraud` would try to run a program called `CLUSTER`.
- `IMAGES=( ... )` is a Bash **array**, and `"${IMAGES[@]}"` expands to all its items.
- `A || B` means "run B only if A failed". So: "if a cluster named `fraud` exists, do nothing; otherwise create it." `grep -qx` is quiet (`-q`, print nothing, just set the exit code) and matches the whole line exactly (`-x`).
- `for img in ...; do ...; done` loops over the images and loads each one into the cluster.

:::try Look inside a running container
With the platform running (`docker compose up -d`), open a shell *inside* the scoring container and look around. It is a small Linux machine of its own:

```bash
docker compose exec scoring sh
pwd                 # /app, set by WORKDIR in the Dockerfile
whoami              # app, a non-root user created in the Dockerfile
env | grep -E "KAFKA|REDIS|MLFLOW"
ls /tmp/prometheus  # metric files written by the two uvicorn workers
exit
```

Then compare with the environment of the Spark container: `docker compose exec spark-features env | grep REDIS`. Same variable, same value, completely different program.
:::

## Package managers and PATH

Linux installs software with a **package manager**: `apt` on Ubuntu and Debian (`apt-get install libgomp1`, which our Python Dockerfile does because LightGBM needs that library), `brew` on macOS. Python has its own, `pip`.

When you type `python3`, how does the shell find it? It looks through the directories listed in the `PATH` environment variable, in order, and runs the first match. `echo $PATH` shows the list; `which python3` shows which one wins. Most "command not found" errors are PATH problems.

## Summary

- Linux is a free Unix-like operating system; every part of the platform runs on it.
- The file system is one tree from `/`. Paths are absolute (from `/`) or relative (from where you are).
- Pipes join small programs; environment variables configure them; exit codes report success or failure. The platform's configuration, startup order and CI quality gates are built on these three ideas.
- Scripts start with a shebang and should use `set -euo pipefail`.

## Watch

[[video:rrB13utjYV4|Linux in 100 Seconds|Fireship|English|2 min]]
[[video:I4EWvMFj37g|Bash in 100 Seconds|Fireship|English|2 min]]
[[video:YbixL2pA1cI|Linux Command Line Tutorial for Beginners, Full Course (Part 1)|EdxPath|English|long]]

## Certification

[[cert:Linux Foundation Certified System Administrator (LFCS)|The Linux Foundation|https://training.linuxfoundation.org/certification/linux-foundation-certified-sysadmin-lfcs/|A hands-on, performance-based exam. Worth it if you lean towards DevOps or platform engineering.]]

You do not need a certificate to be good at Linux. If you want a structured goal, the LFCS is respected because it is practical: you solve real tasks in a real terminal.

## Exercises

:::exercise Count the services
Using only `grep` and `wc` on `docker-compose.yml`, roughly count how many services use `build:` (built from this repository) versus `image:` only. Hint: `grep -c` counts matching lines.
???
`grep -c "build:" docker-compose.yml` counts services built from local Dockerfiles (mlflow, trainer, spark-features, scoring, producer, so 5). Lines with `image:` include both kinds, because built services also name their image (`image: fraud-serving:dev`), so `grep -c "image:"` gives a bigger number. To see only pulled images, pipe through a second grep: `grep "image:" docker-compose.yml | grep -v ":dev"`. This shows how pipes let you refine a question step by step.
:::

:::exercise Defaults
If you run `python -m fraud.producer` on your laptop with no environment variables set, which Kafka address does it use, and why does that address work from your laptop but not from inside another container?
???
It uses `localhost:19092`, the default in `os.getenv("KAFKA_BOOTSTRAP", "localhost:19092")`. Compose publishes Redpanda's external listener on port 19092 of your laptop, so `localhost:19092` reaches it. Inside a container, `localhost` means the container itself, not your laptop, so containers must use the service name `redpanda:9092` on the internal listener. Chapter 3 and Chapter 10 explain listeners in detail.
:::

:::exercise Strict mode
What would happen in `kind-up.sh` if `set -e` were removed and the `docker build` of the Spark image failed?
???
The script would continue: it would try to load a missing or stale `fraud-spark:dev` image into the cluster and apply the manifests, and you would discover the problem much later as a confusing Kubernetes error (for example `ErrImagePull`). With `set -e` the script stops right at the failing build, where the error message is clear.
:::

:::exercise Exit code detective
Run `curl -sf localhost:8000/readyz; echo "exit code: $?"` while the platform is running, then stop Redis with `docker compose stop redis` and run it again. What changes, and why? (Start Redis again afterwards with `docker compose start redis`.)
???
While everything is healthy, `/readyz` returns HTTP 200 and `curl -f` exits with 0. With Redis stopped, the service's readiness check (`features.ping()`) fails, the endpoint returns HTTP 503, and `curl -f` turns an HTTP error into exit code 22. This is exactly the signal Docker Compose health checks and Kubernetes readiness probes use to stop sending traffic to a service that cannot do its job.
:::
