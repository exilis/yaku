# yaku — Repository Rules

Agentic translation engine (TypeScript, pnpm monorepo). The behavioral
contract lives in `docs/allium/*.allium`; code and spec must never drift.

## Hard rules (non-negotiable)

1. **Spec-driven development.** Any change that adds, modifies, or removes
   observable behavior MUST go through the allium spec first:
   - Update `docs/allium/yaku-core.allium` (engine/surfaces) or
     `docs/allium/yaku-autotune.allium` (optimizer) BEFORE implementing.
   - Run `allium check docs/allium` — zero error-severity findings required.
   - After implementation, verify spec↔code consistency (weed pass): every
     touched rule must match the code, with file:line evidence.
   - Record design decisions in `docs/superpowers/specs/YYYY-MM-DD-<topic>-decisions.md`
     (why this approach, what was rejected). Non-blocking spec gaps go to
     `docs/allium/drift-notes/YYYY-MM-DD-<topic>.md`.
   - Pure refactors, doc-only changes, and dependency bumps are exempt.
2. **All checks green before any commit.** Run and pass, in this order:
   `pnpm lint && pnpm format:check && pnpm build && pnpm typecheck && pnpm test`
   plus `allium check docs/allium` when specs changed. Never commit with a
   failing or skipped check; never weaken a check to make it pass.
3. **Tests accompany behavior.** New behavior ships with tests that pin it.
   Bug fixes ship with a test that fails without the fix. Test files are
   typechecked (`tsconfig.test.json`) — keep them strict-clean.
4. **No secrets in git.** `.openai-api-key` and `eval/out/`, `autotune/`,
   `tmp/` are gitignored — keep it that way. Never hardcode keys, never
   commit run artifacts.
5. **The three surfaces stay in lockstep.** CLI, HTTP API, and MCP are thin
   wrappers over the same `translate()` contract: identical request schema,
   identical profile-merge ordering (profile over RAW body, then validate).
   A behavior change in one surface must be applied to all three, and the
   spec's `surface` blocks updated.
6. **Destructive operations require explicit confirmation.** An unfiltered
   TM invalidation must keep its `--all` / `all: true` guard on every surface.
   Never add a bulk-delete path without one.
7. **Autotune integrity is inviolable.** Candidate evaluation runs with TM
   disabled and a pinned judge; the `tm` key stays out of the search space;
   an unconfirmed winner (failed full-set floor) is never activated; profile
   versions are immutable. These are spec rules — changing them means
   changing the spec first and justifying it in a decision log.

## Allium workflow

```bash
allium check docs/allium          # gate: no error-severity findings
```

- The CLI (3.0.4) exits non-zero for ANY diagnostic (info/warning included).
  Gate on output content — lines matching `error` severity — not exit code.
  CI does this (`.github/workflows/allium.yml`); do the same locally.
- Accepted-warning baseline: `noExit` on terminal statuses and
  `entity.unused` on the caller-supplied `Segment` are inherent to the
  modeling style and documented in the specs. Do not add new warning classes
  without documenting them in a drift note.
- A green `allium check` is necessary, not sufficient: the checker does not
  reliably validate field references through bindings. The weed pass (manual
  rule-by-rule spec-vs-code audit) is the real consistency instrument.
- Spec style: rule binding names are lowercased entity names
  (`segmentresult`, `grouploop`) so the checker's status-flow analysis
  connects rules to entity transitions. Creation rules assign initial
  statuses explicitly.

## Build & test

```bash
pnpm install --frozen-lockfile
pnpm build        # tsc -b all packages (build BEFORE typecheck: dependents
                  # resolve @yaku/core via its emitted dist/*.d.ts)
pnpm typecheck    # per-package tsc --noEmit + tsconfig.test.json (test files)
pnpm test         # vitest, all packages
pnpm lint         # eslint
pnpm format:check # prettier (pnpm-lock.yaml is ignored via .prettierignore)
```

## Health Stack

- typecheck: pnpm typecheck
- lint: pnpm lint
- test: pnpm test
- format: pnpm format:check
- spec: allium check docs/allium

## Layout

| Path                                             | What                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `packages/core`                                  | Engine: `translate()`, schemas, agentic loop, gates, TM backends |
| `packages/cli` / `packages/api` / `packages/mcp` | The three surfaces                                               |
| `packages/autotune`                              | Self-improving optimizer + profile lifecycle                     |
| `docs/allium/`                                   | Behavioral specs (authoritative) + `drift-notes/`                |
| `docs/superpowers/specs/`                        | Decision logs                                                    |
| `docs/superpowers/plans/`                        | Implementation plans                                             |
| `eval/`                                          | Eval harness (measurement tooling — out of spec scope)           |

## Conventions

- Conventional commits (`feat:`, `fix:`, `refactor:`, `style:`, `ci:`, `docs:`),
  scope by package when it helps (`fix(core): ...`).
- All packages are `"private": true` — do not remove that without a
  publishing plan (files/exports/license are not publish-ready).
- Prefer editing existing files; never commit generated artifacts.
