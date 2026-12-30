# Architecture

Weft supports text chat and Code or Ask sessions against a GitHub repository. Each turn is a
job that a worker picks up, runs to completion and records.
This page is the map; the package READMEs have the detail, and
[`decisions/`](decisions) records why each piece works the way it does.

```mermaid
flowchart LR
  web["web<br/>Next.js chat UI"] -- HTTP --> api["api<br/>Express"]
  api -- "SSE (live steps)" --> web
  api -- "runs, publish jobs" --> redis[("Redis<br/>BullMQ + streams")]
  api <--> pg[("Postgres<br/>Neon")]
  redis --> worker["worker"]
  worker -- "live events" --> redis
  worker <--> pg
  worker -- "exec" --> sandbox["Docker sandbox<br/>per chat"]
  worker -- "model requests" --> llm["LLM provider"]
  worker -- "push, open PR" --> gh["GitHub<br/>(as a GitHub App)"]
```

## Components

| Part               | Responsibility                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `apps/web`         | Chat UI: conversations, the live work log, the changes panel, commit and Create PR dialogs. |
| `apps/api`         | Sessions, messages, commits, cancel, publish requests; relays a run's live stream as SSE.   |
| `apps/worker`      | Executes turns and publish jobs. Stateless apart from a small pool of kept sandboxes.       |
| `packages/agent`   | The agent: tools and loop, independent of where it runs. Also the eval suite.               |
| `packages/sandbox` | Docker containers with no network, no capabilities, uid 1000 and resource limits.           |
| `packages/llm`     | One interface over Anthropic, OpenAI-compatible APIs (OpenAI, Gemini, OpenRouter), a mock.  |
| `packages/db`      | Schema and queries (Drizzle). Postgres is the source of truth.                              |
| `packages/queue`   | The `runs` and `publish` queues and the per-run Redis live stream.                          |
| `packages/checks`  | Checks on a diff before commit and publish: secrets, workflow files, rewritten tests.       |
| `packages/github`  | GitHub App auth: app JWT, repo-scoped installation tokens, pull request calls.              |

## A turn, end to end

1. **Message.** The API stores the message as the session's next run (`turn` = 1, 2, …) and
   queues its id. A unique index allows one active turn per session.
2. **Claim.** A worker claims the run and gets an `attempt` number, a fencing token: every later
   write is conditional on it, so a cancelled or taken-over run can't overwrite a newer result.
3. **Sandbox (Code and Ask).** A follow-up reuses the sandbox its chat kept from the previous turn, after
   checking it still matches. Otherwise the worker clones on the host and starts a sandbox from
   the repo's dependency image (dependencies as copy-on-write layers), or installs dependencies
   with network, then cuts the network. Earlier turns' work is restored by applying the latest
   cumulative diff.
4. **Agent (Code and Ask).** The loop sends the conversation and a short repository overview to the model and
   runs its tool calls in the sandbox (`grep`, `glob`, `view_file`, exact-string edits,
   commands, tests) until it replies without calling a tool. It searches the code itself; there
   is no embedding index. Every step is saved as a trace and streamed live, the reply as it is
   written.
5. **Diff and verify (Code and Ask).** The worker collects the change as a binary-safe git diff against the
   base branch, then reruns the test command itself in a fresh sandbox with only that diff
   applied, so nothing the agent left outside the diff affects the verdict.
6. **Record.** Status, diff, tokens, timings and failure detail are written (fenced); the
   sandbox is kept for the next turn or destroyed.

## Repository-free chat

The API accepts `POST /sessions` with `{ "kind": "chat", "message": "Hello" }` and optional
`config.provider` and `config.model`. Follow-ups inherit the session kind. Code and Ask remain
available on coding sessions. Legacy session and standalone run creation still default to coding.

After claiming a chat run, the worker loads up to the eight most recent successful exchanges
from Postgres, oldest first. Each past message and reply is kept up to 2,000 UTF-16 code units
including a trailing ellipsis if shortened. The latest user message is passed in full, up to
the API's 20,000-character limit. Cancelled and failed turns remain visible in the transcript
and are excluded from model history. The model receives text messages and an output cap of
2,048 tokens. A reply exceeding that cap or 24,000 UTF-16 code units fails without a final
summary. Empty replies, refusals and unexpected tool calls are recorded as unsuccessful turns.

The worker uses the same provider resolution, retry and attempt fencing as Code and Ask.
Redis carries live text and retry resets, while Postgres keeps the attempt trace, token usage,
and final summary. If enqueueing fails, the saved turn can be stopped in the conversation.
The existing worker startup reconciliation may recover queued jobs on restart.

Apply database migration `0009_chat_kind` first. Upgrade or stop every old worker before
enabling chat writes through the new API, then deploy the web app. Old workers on the shared
queue can claim a chat job and route it into repository execution. Rolling back to old
workers after enabling chat requires draining all active chat jobs and disabling chat writes;
chat rows remain in the database.

## Publishing

The user commits when work is ready, with a message drafted by the model and edited in a
dialog. Create PR queues a publish job: the worker pushes one git commit per saved commit to a
`weft/<title>-<id>` branch, as the app's bot, and opens the pull request with a generated title
and description. Pushes only move the branch forward. The installation token is scoped to one
repository, lives about an hour, reaches git only as an environment-provided header, and never
enters a sandbox.

## Design principles

- **Postgres is the truth; Redis is transport.** Queue jobs carry only ids; live streams expire.
  A lost stream or job never loses a result.
- **Untrusted code only runs in the sandbox.** Install scripts and tests included; the host only
  clones, copies and pushes.
- **Verify, don't trust.** Tests are rerun outside the agent's sandbox, and nothing is committed
  or published while they fail.
- **Provider-agnostic agent.** The loop never knows which model it talks to, and each chat picks
  its own.
- **Bounded turns.** Steps, a token budget ([ADR 0010](decisions/0010-token-budget.md)), and
  sandbox CPU, memory, disk and time limits cap what one turn can cost.
- **Measured changes.** Phase timings on every run, and an eval suite
  ([ADR 0007](decisions/0007-agent-evals.md)) for agent changes.

## Known limits

One worker's sandbox pool is in memory, so a follow-up on another worker starts cold. Incremental
installs are npm only. Only public repositories with the app installed can be published. The
sandbox uses Docker with no network. The web app provides single-operator authentication for a
private deployment. Shared tenancy and per-user turn or sandbox quotas are outside this design.
