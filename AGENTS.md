# Harness

Custom Orchestrator Harness — classifies agentic tasks, picks the right LLM, and invokes OpenCode via its SDK.

## Quick Start

```bash
# Install dependencies
bun install

# Check all providers and models
bun run src/cli.ts doctor

# Run a task (dry-run first to verify routing)
bun run src/cli.ts implement --dry-run "rename UserService to AccountService"

# Run a task for real
bun run src/cli.ts implement "add auth middleware to the API"

# Override model selection
bun run src/cli.ts implement --model deepseek-v4-pro "refactor the database layer"

# Pipe long tasks via stdin
echo "Long task description..." | bun run src/cli.ts implement --file -
```

## Commands

| Command | Description |
|---------|-------------|
| `harness <mode> <task>` | Run a task in the given mode |
| `harness doctor` | Check all provider and model health |
| `harness <mode> --dry-run` | Show decision chain without executing |
| `harness <mode> --verbose` | Show decision chain before executing |

## Modes (Phase 1: implement only)

| Mode | Description | Default Model |
|------|-------------|---------------|
| `implement` | Write code — diffs, commits | deepseek-v4-pro (complex) / deepseek-v4-flash (simple) |

Phase 2 adds: design, test, review, deploy, debug, summarize, research

## Architecture

```
CLI → TaskAnalyzer (heuristic) → Classifier (Deepseek Flash) → Router (YAML rules) → Provider Adapter → OpenCode SDK
```

Override precedence: `--model` > `--mode` > routing rules > classifier output

## Configuration

- `config/models.yml` — Model registry (id, transport, capabilities, cost)
- `config/routing-rules.yml` — Mode + conditions → model routing
- `config/providers.yml` — API keys and endpoints (copy to `providers.local.yml` for secrets)

## Development

```bash
bun install           # Install dependencies
bun run check         # Lint and format check
bun run test          # Run tests
bun run typecheck     # Type check
bun run build         # Compile to bin/harness
```

## Project Structure

```
src/
├── analyzer.ts        # TaskAnalyzer: heuristic predicate computation
├── classifier.ts      # Classifier interface + DeepseekFlashClassifier
├── router.ts          # YAML rule engine with Zod validation
├── executor.ts        # OpenCode SDK wrapper
├── telemetry.ts       # SQLite logging
├── cli.ts             # CLI entrypoint
├── doctor.ts          # harness doctor command
├── config.ts          # Config loader (YAML + Zod)
├── types.ts           # Shared type definitions
├── providers/
│   ├── base.ts        # ModelCall interface
│   ├── deepseek.ts    # Deepseek direct adapter
│   └── opencode-go.ts # OpenCode Go adapter
├── prompts/
│   └── classifier.xml # Classifier prompt template
├── modes/
│   └── implement.ts   # Mode configuration
config/
├── models.yml          # Model registry
├── routing-rules.yml   # Routing rules
├── providers.yml       # API keys and endpoints (template)
└── providers.local.yml # Actual secrets (gitignored)
skills/
└── implement/SKILL.md  # Implementation mode system prompt
```

## See Also

- Spec: `artifacts/04-custom-orchestrator-harness.md`
- Project top note: `obsidian/1 Projects/Custom Orchestrator Harness/00 Top Note.md`
- Memory index: `memory/index.md`