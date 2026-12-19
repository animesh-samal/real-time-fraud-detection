---
title: Kubernetes and kind
part: 5
subtitle: Declaring what you want, and letting a control loop make it so
minutes: 65
learn: explain why orchestration exists and the declarative control-loop idea; name the cluster components; read Pods, Deployments, Services, ConfigMaps, Jobs, probes, resources, security contexts, disruption budgets and HorizontalPodAutoscalers in our manifests; compute the HPA's scaling decision; use Kustomize and kind; run and inspect the platform with kubectl
---

## From one machine to many

Docker Compose runs containers on **one** machine. A real fraud platform runs on many, and needs answers to questions Compose does not ask. Which machine should each container run on? What if a machine dies at 3 a.m.? How do we roll out a new version without downtime? How do we add replicas when traffic doubles, and remove them at night?

Google faced these questions in the early 2000s and built an internal system called **Borg**, which ran essentially all of Google's services. In 2014, Google engineers released an open-source successor designed from Borg's lessons: **Kubernetes** (Greek for "helmsman", abbreviated **K8s**: K, eight letters, s). In 2015 Google donated it to the newly formed **Cloud Native Computing Foundation (CNCF)**. Today every major cloud offers managed Kubernetes (EKS, AKS, GKE) and it is the standard platform for running containers in production.

## The big idea: declare, then reconcile

With Compose you mostly say *do this*: start these containers. With Kubernetes you say *this is what I want*: "two replicas of the scoring API, each with half a CPU, reachable on port 8000". You submit that **desired state** to the cluster, and **controllers** continuously compare it with the **actual state** and act to close any gap. A pod crashes: the actual count is 1, desired is 2, so the controller starts another. A machine dies: its pods are recreated elsewhere. This **reconciliation loop** is the heart of Kubernetes.

:::analogy The thermostat
You do not tell a heating system "burn gas for 12 minutes". You set the thermostat to 21 °C, and it keeps measuring and adjusting, forever. Kubernetes objects are thermostat settings for software.
:::

## The cluster

:::figure A Kubernetes cluster: the control plane decides, the nodes run the pods
<svg viewBox="0 0 720 260" width="720">
<g font-family="Inter, sans-serif" font-size="12">
<rect x="20" y="20" width="250" height="220" rx="14" fill="#ede9fe" stroke="#7c3aed"/>
<text x="145" y="44" text-anchor="middle" font-weight="700" fill="#5b21b6" font-size="14">Control plane</text>
<g fill="#7c3aed"><rect x="40" y="60" width="210" height="34" rx="8"/><rect x="40" y="102" width="210" height="34" rx="8"/><rect x="40" y="144" width="210" height="34" rx="8"/><rect x="40" y="186" width="210" height="34" rx="8"/></g>
<g fill="#fff" text-anchor="middle" font-weight="700"><text x="145" y="82">API server (kubectl talks to it)</text><text x="145" y="124">etcd (stores desired state)</text><text x="145" y="166">scheduler (places pods)</text><text x="145" y="208">controller manager (loops)</text></g>
<g>
<rect x="320" y="20" width="380" height="100" rx="14" fill="#e0f2fe" stroke="#0284c7"/>
<rect x="320" y="140" width="380" height="100" rx="14" fill="#e0f2fe" stroke="#0284c7"/>
<text x="336" y="42" font-weight="700" fill="#075985">Node 1: kubelet + container runtime</text>
<text x="336" y="162" font-weight="700" fill="#075985">Node 2: kubelet + container runtime</text>
<g fill="#0284c7"><rect x="336" y="56" width="104" height="48" rx="8"/><rect x="452" y="56" width="104" height="48" rx="8"/><rect x="568" y="56" width="104" height="48" rx="8"/><rect x="336" y="176" width="104" height="48" rx="8"/><rect x="452" y="176" width="104" height="48" rx="8"/></g>
<g fill="#fff" text-anchor="middle" font-weight="700"><text x="388" y="85">scoring</text><text x="504" y="85">redis</text><text x="620" y="85">bridge</text><text x="388" y="205">scoring</text><text x="504" y="205">mlflow</text></g>
</g>
<path d="M270 130 L320 70" stroke="#94a3b8" stroke-width="2"/><path d="M270 130 L320 190" stroke="#94a3b8" stroke-width="2"/>
</g>
</svg>
:::

- The **control plane** is the brain: the **API server** (everything, including `kubectl`, talks to it), **etcd** (a consistent key-value store holding all objects), the **scheduler** (chooses a node for each new pod based on requested resources) and the **controller manager** (runs the reconciliation loops).
- **Nodes** are the machines that run workloads. Each runs a **kubelet** (an agent that makes sure the pods assigned to its node are running) and a container runtime (containerd).

## kind: a whole cluster in Docker

Real clusters need several machines. **kind** ("Kubernetes IN Docker") runs each Kubernetes node as a Docker container on your laptop, so you can create a complete, conformant cluster in a minute and throw it away after. It was built to test Kubernetes itself and is perfect for learning and CI.

```yaml file=k8s/kind-config.yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: fraud
nodes:
  - role: control-plane
    extraPortMappings:
      - { containerPort: 30080, hostPort: 8000 }   # scoring API
      - { containerPort: 30030, hostPort: 3000 }   # Grafana
      - { containerPort: 30090, hostPort: 9090 }   # Prometheus
      - { containerPort: 30050, hostPort: 5000 }   # MLflow
```

A single node acting as both control plane and worker. `extraPortMappings` forward ports from your laptop into the node container, so the same `localhost:8000` URLs work as with Compose. Ports 30080 and friends are the **NodePorts** our Services open, explained below.

`scripts/kind-up.sh` automates the rest: create the cluster, build the five images, `kind load docker-image` each one into the cluster (kind's nodes cannot see your laptop's Docker images otherwise), create ConfigMaps for Grafana, `kubectl apply -k k8s`, then wait for the training Job and the scoring rollout.

## The objects, through our manifests

Every Kubernetes object is a YAML document with the same skeleton: `apiVersion`, `kind`, `metadata` (name, labels) and `spec` (the desired state). Here is the scoring service, piece by piece.

### Pods and Deployments

A **Pod** is the smallest unit: one or more containers that share a network address and can share volumes. You rarely create Pods directly. A **Deployment** manages a set of identical pods: it keeps the right number running and performs rolling updates.

```yaml file=k8s/scoring.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: scoring
spec:
  replicas: 2
  selector: { matchLabels: { app: scoring } }
  template:
    metadata:
      labels: { app: scoring }
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "8000"
    spec:
      containers:
        - name: scoring
          image: fraud-serving
          imagePullPolicy: IfNotPresent
          command: ["uvicorn", "fraud.serving.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--no-access-log"]
```

- `replicas: 2`: keep two pods running.
- `selector` and `template.metadata.labels`: **labels** are key-value tags; the Deployment owns every pod labelled `app: scoring`. Labels are how everything in Kubernetes finds everything else.
- `template` is the pod blueprint. Changing it (for example the image) triggers a **rolling update**: new pods start, become ready, and only then are old ones removed.
- `annotations` are non-identifying metadata; here they tell Prometheus to scrape these pods on port 8000 (Chapter 22).
- `imagePullPolicy: IfNotPresent` uses the image already loaded into the node instead of pulling from a registry.

### Configuration: ConfigMaps and env

```yaml file=k8s/scoring.yaml
envFrom: [{ configMapRef: { name: fraud-config } }]
env:
  - { name: MODEL_REFRESH_SECONDS, value: "30" }
  - { name: PROMETHEUS_MULTIPROC_DIR, value: /tmp/prometheus }
```

A **ConfigMap** holds configuration as key-value pairs, separate from images. `envFrom` turns every key into an environment variable, the Kubernetes equivalent of Compose's `x-python` anchor. Secrets (passwords, tokens) go in **Secrets**, a similar object with tighter access control.

### Probes

```yaml file=k8s/scoring.yaml
startupProbe:
  httpGet: { path: /healthz, port: http }
  periodSeconds: 5
  failureThreshold: 60
readinessProbe:
  httpGet: { path: /readyz, port: http }
  periodSeconds: 5
livenessProbe:
  httpGet: { path: /healthz, port: http }
  periodSeconds: 10
lifecycle:
  preStop: { sleep: { seconds: 5 } }
```

The kubelet calls these endpoints (Chapter 17). A failing **readiness** probe removes the pod from its Service's endpoints, so it receives no traffic, without restarting it. A failing **liveness** probe restarts the container. A newly started pod receives traffic only once `/readyz` passes, that is, once its champion model is loaded and Redis answers. That is what makes rolling updates seamless.

The **startup** probe runs first and holds off the other two until it passes. The service loads its models from MLflow before it answers any request, and on a cold registry that can take a while; without a startup probe, the liveness probe could kill the container mid-download and loop forever. Here the pod gets up to 60 × 5 = 300 seconds to start.

The **preStop** hook runs when the pod is told to stop. Removing a pod from the Service's endpoints and sending it SIGTERM happen at the same moment, in parallel, so for a second or two other components may still route requests to a process that is shutting down. Sleeping 5 seconds before the shutdown starts lets the endpoint removal win the race: no failed requests during a rolling update.

### Resources

```yaml file=k8s/scoring.yaml
resources:
  requests: { cpu: 500m, memory: 512Mi }
  limits: { memory: 1Gi }
```

- **Requests** are what the scheduler reserves: half a CPU (`500m` = 500 millicores) and 512 MiB of memory. A node with less free capacity will not get the pod.
- **Limits** are hard caps. Exceeding the memory limit kills the container (OOMKilled). There is deliberately **no CPU limit**: CPU limits cause throttling, which shows up as latency spikes, so many teams set CPU requests only.

### Security context

```yaml file=k8s/scoring.yaml
securityContext:            # pod level
  runAsNonRoot: true
  runAsUser: 10001
  seccompProfile: { type: RuntimeDefault }
...
securityContext:            # container level
  allowPrivilegeEscalation: false
  capabilities: { drop: [ALL] }
```

The Dockerfile already switches to an unprivileged user (Chapter 20); the security context makes Kubernetes *enforce* it. `runAsNonRoot` refuses to start the container as root, `allowPrivilegeEscalation: false` blocks setuid tricks, dropping all Linux **capabilities** removes the fine-grained root powers a web service never needs, and the `RuntimeDefault` **seccomp** profile filters dangerous system calls. If the service were ever compromised, the attacker would land in a much smaller box. These settings meet the Kubernetes "restricted" Pod Security Standard.

### Disruption budgets

```yaml file=k8s/scoring.yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: scoring
spec:
  minAvailable: 1
  selector: { matchLabels: { app: scoring } }
```

Probes protect against *failures*. A **PodDisruptionBudget** protects against *voluntary disruptions*: an operator draining a node for an upgrade, or the cluster autoscaler removing one. Kubernetes will not evict a scoring pod if that would leave fewer than one running, so a node drain waits until a replacement is ready elsewhere.

### Volumes

```yaml file=k8s/scoring.yaml
volumes:
  - name: prom
    emptyDir: { medium: Memory }
```

An **emptyDir** volume lives as long as the pod; `medium: Memory` puts it in RAM. It is the equivalent of Compose's tmpfs for the metrics files.

### Services: stable addresses

Pods come and go, and each new pod gets a new IP address. A **Service** gives a stable name and virtual IP, and load-balances across all *ready* pods matching its selector:

```yaml file=k8s/scoring.yaml
apiVersion: v1
kind: Service
metadata:
  name: scoring
spec:
  type: NodePort
  selector: { app: scoring }
  ports: [{ port: 8000, targetPort: http, nodePort: 30080 }]
```

Inside the cluster, other pods reach it at `http://scoring:8000` (cluster DNS, like Compose's service names). `type: NodePort` additionally opens port 30080 on every node, which kind maps to your `localhost:8000`. Other types: `ClusterIP` (internal only, the default) and `LoadBalancer` (asks the cloud for an external load balancer).

### Jobs

The trainer is not a long-running service; it should run to completion once:

```yaml file=k8s/trainer-job.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: train-models
spec:
  backoffLimit: 6
  template:
    spec:
      restartPolicy: OnFailure
```

A **Job** runs pods until one succeeds, retrying up to `backoffLimit` times (MLflow might still be starting). Its training command uses `--if-missing`, so re-applying the manifests does not retrain if the aliases already exist. A **CronJob** runs a Job on a schedule, ideal for nightly retraining.

### Autoscaling

```yaml file=k8s/scoring.yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: scoring
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: scoring }
  minReplicas: 2
  maxReplicas: 6
  metrics:
    - type: Resource
      resource: { name: cpu, target: { type: Utilization, averageUtilization: 70 } }
```

The **HorizontalPodAutoscaler** (HPA) adjusts `replicas` between 2 and 6 to keep average CPU usage near 70% of the *requested* CPU. Its formula is simple:

> desired = ceil( current replicas × current utilisation ÷ target utilisation )

With 2 pods at 140% of their request: ceil(2 × 140 / 70) = **4 pods**. Why 70% and not 100%? Chapter 19's queueing knee: latency explodes near saturation, and new pods take time to start and load models, so the HPA must act while there is still headroom. Watch it work:

[[sim:k8s]]

:::note kind needs metrics-server for the HPA
The HPA reads CPU usage from the **metrics-server** add-on, which managed clouds install by default but kind does not. Without it, `kubectl get hpa` shows `<unknown>` and the HPA never scales. `scripts/kind-up.sh` installs it for you, pinned to a release, and adds the `--kubelet-insecure-tls` argument because kind's kubelets use self-signed certificates. Never use that flag on a real cluster.
:::

### Recreate versus rolling

The Spark Deployment uses `strategy: { type: Recreate }`: stop the old pod before starting the new one. Two Spark jobs writing the same checkpoint at once would corrupt it, so for this one service, a few seconds of downtime beats overlap. The scoring Deployment uses the default rolling update.

## Kustomize: one set of manifests, many environments

```yaml file=k8s/kustomization.yaml
namespace: fraud
resources:
  - namespace.yaml
  - redpanda.yaml
  # ...
configMapGenerator:
  - name: fraud-config
    literals:
      - KAFKA_BOOTSTRAP=redpanda:9092
      - REDIS_URL=redis://redis:6379/0
      - MLFLOW_TRACKING_URI=http://mlflow:5000
      - MODEL_NAME=fraud-lgbm
images:
  - { name: fraud-serving, newTag: dev }
```

**Kustomize** (built into `kubectl` as `-k`) assembles plain YAML files and applies transformations without templates: put everything in the `fraud` **namespace** (a named partition of the cluster), generate the `fraud-config` ConfigMap, and rewrite image tags. A deployment pipeline would override the `images` entries (for example with `kustomize edit set image`) to point at the GHCR images CI builds, tagged with the commit SHA; kind uses the local `:dev` tags. Production setups add **overlays** (folders that patch a base for staging, production, and so on). The alternative you will meet everywhere is **Helm**, which uses templates and packages ("charts").

## kubectl, the everyday commands

| Command | Does |
|---|---|
| `kubectl -n fraud get pods -o wide` | list pods, their status, node and IP |
| `kubectl -n fraud get deploy,svc,hpa,job` | several object types at once |
| `kubectl -n fraud describe pod <name>` | details and **events** (why it is pending or crashing) |
| `kubectl -n fraud logs -f deploy/scoring` | follow logs from a pod of the Deployment |
| `kubectl -n fraud exec -it deploy/redis -- redis-cli` | run a command inside a pod |
| `kubectl -n fraud port-forward svc/scoring 8001:8000` | tunnel a Service to your laptop |
| `kubectl -n fraud scale deploy/scoring --replicas=3` | change replicas by hand (the HPA may change it back) |
| `kubectl -n fraud rollout restart deploy/scoring` | restart pods one by one |
| `kubectl -n fraud rollout status deploy/scoring` | wait for a rollout to finish |
| `kubectl apply -k k8s` / `kubectl delete -k k8s` | apply or remove everything |

## Try it on the platform

:::try Break things and watch Kubernetes heal them
Requires Docker, kind and kubectl. Stop the Compose stack first (`docker compose down`) since the ports are the same.

1. `./scripts/kind-up.sh` and wait for the URLs to print (the training Job takes several minutes).
2. `kubectl -n fraud get pods`. Then delete a scoring pod: `kubectl -n fraud delete pod <one scoring pod>` and immediately `kubectl -n fraud get pods -w`. A replacement appears within seconds. Ctrl+C to stop watching.
3. `kubectl -n fraud describe deploy scoring` and read the events at the bottom.
4. Trigger a rolling update: `kubectl -n fraud rollout restart deploy/scoring`, while running `curl -s localhost:8000/healthz` in a loop in another terminal: `while true; do curl -s -o /dev/null -w "%{http_code}\n" localhost:8000/healthz; sleep 0.2; done`. You should see an unbroken stream of 200s.
5. Install metrics-server (see the box above), run the load test against `localhost:8000`, and watch `kubectl -n fraud get hpa -w`.
6. Clean up: `kind delete cluster --name fraud`.
:::

## Summary

- Kubernetes orchestrates containers across machines with a declarative model: desired state in etcd, controllers reconciling it continuously.
- The control plane (API server, etcd, scheduler, controllers) decides; kubelets on nodes run pods.
- Deployments manage replicated pods and rolling updates; Services give them a stable name; ConfigMaps hold configuration; Jobs run to completion.
- Readiness gates traffic, liveness restarts; requests drive scheduling, limits cap usage.
- The HPA scales replicas to keep average CPU near a target: desired = ceil(current × utilisation ÷ target).
- Kustomize composes and patches YAML; kind runs a real cluster inside Docker for local work.

## Watch

[[video:PziYflu8cB8|Kubernetes Explained in 100 Seconds|Fireship|English|2 min]]
[[video:s_o8dwzRlu4|Kubernetes Crash Course for Absolute Beginners|TechWorld with Nana|English|1 hour]]
[[video:umXEmn3cMWY|Kubernetes Architecture Explained|TechWorld with Nana|English|15 min]]
[[video:C0v5gJSWuSo|How to run local multi-node Kubernetes clusters using kind|DevOps & AI Toolkit|English|medium]]
[[video:5NXmbV50IxE|Kubernetes Course in Hindi (13 Hours)|Kubesimplify Hindi|Hindi|13 hours]]
[[video:y5gWx4HZDgo|Learn Kubernetes in 1 Hour|Muhammad Zain|Hindi / Urdu|1 hour]]

## Certification

[[cert:Kubernetes and Cloud Native Associate (KCNA)|CNCF and The Linux Foundation|https://www.cncf.io/training/certification/kcna/|Multiple-choice entry-level exam on Kubernetes concepts and the cloud native ecosystem. The right first step after this chapter.]]
[[cert:Certified Kubernetes Application Developer (CKAD)|CNCF and The Linux Foundation|https://training.linuxfoundation.org/certification/certified-kubernetes-application-developer-ckad/|Hands-on exam in a live cluster: Deployments, Services, probes, ConfigMaps, Jobs, resources. Everything in our manifests, under time pressure.]]

## Exercises

:::exercise HPA arithmetic
The HPA targets 70%. Compute the desired replicas for: (a) 2 pods at 50%; (b) 3 pods at 95%; (c) 6 pods at 120%.
???
(a) ceil(2 × 50 / 70) = ceil(1.43) = 2 (it never goes below `minReplicas: 2`). (b) ceil(3 × 95 / 70) = ceil(4.07) = 5. (c) ceil(6 × 120 / 70) = ceil(10.3) = 11, capped at `maxReplicas: 6`. At that point, the cluster is at its configured limit and latency will degrade: time to raise `maxReplicas` or make the service cheaper.
:::

:::exercise Requests and scheduling
A node has 4 CPUs, of which 3.2 are already requested by other pods. Can a new scoring pod (requesting 500m) be scheduled there? Would the answer change if the existing pods were using only 10% of their CPU?
???
Yes. The scheduler looks at *requests*: 3.2 + 0.5 = 3.7, which is within 4 CPUs. If 3.6 were already requested, 3.6 + 0.5 = 4.1 would not fit, even if every existing pod were nearly idle. Actual usage is irrelevant for scheduling; it matters for the HPA and for performance.
:::

:::exercise Readiness at startup
A new scoring pod starts, but MLflow is down so no model can load. Describe what Kubernetes does with it, and what happens to traffic.
???
The liveness probe (`/healthz`) passes, so the pod is not restarted. The readiness probe (`/readyz`) fails because no champion is loaded, so the pod is not added to the Service's endpoints and receives no traffic. The old pods keep serving (during a rolling update, Kubernetes will not remove them until new pods are ready). When MLflow returns, the model store's background refresh loads the model, readiness passes, and the pod joins.
:::

:::exercise Write a CronJob
Write the skeleton of a CronJob that trains a new challenger every night at 02:00, reusing the trainer image and ConfigMap.
???
```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-challenger
spec:
  schedule: "0 2 * * *"
  jobTemplate:
    spec:
      backoffLimit: 3
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: trainer
              image: fraud-training
              envFrom: [{ configMapRef: { name: fraud-config } }]
              command: ["python", "-m", "fraud.training.train", "--rows", "1000000",
                        "--profile", "deep", "--register", "--alias", "challenger",
                        "--out", "/tmp/a", "--min-precision", "0.3"]
```
Add it to the `resources` list in `kustomization.yaml`. The schedule uses cron syntax: minute 0, hour 2, every day.
:::

:::exercise Compose to Kubernetes
Match each Compose feature to its Kubernetes equivalent: (a) service name DNS; (b) `ports: ["8000:8000"]`; (c) `x-python` environment anchor; (d) `restart: unless-stopped`; (e) `depends_on` with `service_healthy`; (f) a named volume.
???
(a) A Service (cluster DNS name). (b) A NodePort or LoadBalancer Service (plus kind's port mapping locally). (c) A ConfigMap with `envFrom`. (d) A Deployment's controller restarting pods (and the pod `restartPolicy`). (e) There is no direct equivalent: Kubernetes prefers readiness probes and retries; apps should tolerate dependencies being unavailable (our API returns 503 and retries model loading). Init containers can wait for dependencies if needed. (f) A PersistentVolumeClaim.
:::
