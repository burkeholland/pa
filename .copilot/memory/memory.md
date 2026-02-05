# PA Project Memory

## Project Overview
- **Name**: PA (Personal Assistant)
- **Type**: Autonomous CLI agent
- **Runtime**: Bun (Node.js 20+ compatible)
- **UI**: @opentui/core terminal UI framework
- **AI**: GitHub Copilot SDK (@github/copilot-sdk)

## Key Files
- `src/index.ts` - Main entry point, session management, event handlers
- `src/tui.ts` - Terminal UI with spinner, streaming, input handling
- `src/memory.js` - Semantic memory with embeddings
- `src/skills.js` - Skill system for learned procedures

## Self-Extending Architecture

The agent extends itself via `~/.pa/` - NEVER by modifying `src/`:
- `~/.pa/skills/` - Skills (auto-discovered by SDK)
- `~/.pa/tools/` - TypeScript CLIs (run via `bun run`)

**Rules:**
1. Use `skill-creator` skill to create new skills
2. All tools MUST be TypeScript - NEVER Python
3. Skills should reference tools when CLI functionality is needed

See `system-prompt.md` and `.github/copilot-instructions.md` for full details.

## Session Log

### 2026-02-04: Replaced OpenTUI with simple readline
- Removed @opentui/core dependency
- New TUI uses Node readline for input (paste-friendly, native history)
- Ephemeral status line for tools/thinking (overwrites with \r)
- Only shows errors, success is silent
- Streaming output via direct stdout

### 2026-02-04: Fixed browser_profile_open hang
- Issue: `openBrowserWithProfile()` hung waiting for `proc.on("close")` when agent-browser runs in daemon mode
- Fix: Added output-based success detection (looks for ✓) + 10 second timeout fallback
- Added guards to prevent state mutation after resolution

### 2026-02-03: Self-extension architecture
- Updated `system-prompt.md` and created `.github/copilot-instructions.md`
- Rule: Always use `find-skills` before creating new skills
- Rule: Tools MUST be TypeScript in `~/.pa/tools/`

### 2026-02-03: Added thinking spinner
- Added event handlers for `assistant.turn_start`, `assistant.reasoning_delta`, `assistant.turn_end`
- Spinner auto-clears when agent output starts

### 2026-02-03: Agent Team Architecture Design
- Created comprehensive architecture doc: `.copilot/memory/agent-team-architecture.md`
- 8 agent roles: Tech Lead, Developer, Reviewer, Test Runner, Fixer, Research, Security Auditor, Health Monitor
- Key decisions: Git worktrees for isolation, GitHub-native communication, 3-round review limit
- Self-healing loops for test failures, review deadlocks, and broken main branch
