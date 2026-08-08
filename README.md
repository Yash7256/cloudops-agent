# CloudOps Agent

LLM-driven incident investigation and automated remediation platform.

Monorepo managed with [pnpm workspaces](https://pnpm.io/workspaces) and
TypeScript [project references](https://www.typescriptlang.org/docs/handbook/project-references.html)
for fast, incremental, dependency-ordered builds.

## Structure

```
cloudops-agent/
├── apps/
│   ├── api/                 # @cloudops/api     – Fastify backend (stub)
│   └── web/                # @cloudops/web     – Next.js frontend (stub)
├── packages/
│   ├── agent-core/         # @cloudops/agent-core – LLM provider abstraction + tool calling
│   └── db/                 # @cloudops/db       – Prisma schema + generated client
├── tsconfig.base.json      # shared strict compiler options
├── tsconfig.json           # root project that references every workspace
├── pnpm-workspace.yaml     # wires up apps/* and packages/*
└── package.json            # workspace-wide build/lint/typecheck/test scripts
```

## Prerequisites

- Node.js >= 20
- pnpm >= 9 (`npm i -g pnpm` or `corepack enable`)

## Getting started

```bash
pnpm install     # installs all workspace dependencies
pnpm build       # builds every package (topological order via project references)
pnpm typecheck   # type-checks every package without emitting
pnpm lint        # placeholder until an ESLint config lands
pnpm test        # placeholder until tests land
```

`pnpm build` emits each workspace to its own `dist/`. Because workspaces declare
TypeScript `references` to one another, `tsc -b` builds dependencies first and
skips unchanged projects on subsequent runs (incremental).

## Workspaces

| Path                  | Package                | Purpose                                                        |
| --------------------- | ---------------------- | -------------------------------------------------------------- |
| `apps/api`            | `@cloudops/api`        | Fastify HTTP + WebSocket backend                               |
| `apps/web`            | `@cloudops/web`        | Next.js dashboard                                              |
| `packages/agent-core` | `@cloudops/agent-core` | LLM providers (Gemini/Grok), tool-calling, agent state machine |
| `packages/db`         | `@cloudops/db`         | Prisma schema, generated client, shared `PrismaClient` factory |

## Tooling notes

- Packages compile as ES modules (`"type": "module"`, NodeNext resolution).
  `apps/web` overrides module resolution to the bundler style used by Next.js.
- New internal dependencies: add `"@cloudops/<pkg>": "workspace:*"` to
  `package.json` and a matching `references` entry in both the package's
  `tsconfig.json` and `tsconfig.build.json`.
