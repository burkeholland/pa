# Autonomous Agent Team Architecture

## Overview

A self-organizing team of AI agents that can take a backlog of issues, implement features in parallel, review each other's work, and ship code—with zero human intervention required (but humans can observe and intervene).

---

## The Agents

### 1. **Tech Lead (Orchestrator)**
**Model**: claude-opus-4.5 or gpt-5.2 (needs strategic reasoning)

**Responsibilities**:
- Reads GitHub issues and prioritizes the backlog
- Breaks epics into implementable tasks
- Assigns tasks to available Developer agents
- Monitors overall progress and health
- Escalates to human when stuck (Slack/Discord notification)
- Decides when to merge approved PRs

**Calls**:
- Spawns Developer agents with task assignments
- Spawns Reviewer agents when PRs are ready
- Queries Health Monitor for system status

**Singleton**: Yes (one per repo)

---

### 2. **Developer (Implementer)**
**Model**: claude-sonnet-4 or gpt-5.1-codex (good balance of speed/quality)

**Responsibilities**:
- Works in an isolated git worktree
- Implements the assigned task
- Writes tests for new code
- Runs tests locally before pushing
- Creates PR with detailed description
- Responds to review feedback (up to N iterations)

**Calls**:
- Spawns Test Runner to validate changes
- Can spawn Research Agent for unfamiliar APIs
- Notifies Tech Lead when PR is ready

**Parallelism**: Many (one per task, limited by worktree slots)

---

### 3. **Reviewer (Quality Gate)**
**Model**: gpt-5.2-codex or claude-opus-4.5 (needs critical thinking)

**Responsibilities**:
- Reviews PRs with strict standards
- Focuses on: bugs, security, logic errors, test coverage
- Ignores: style, formatting, naming bikesheds
- Approves or requests changes with specific feedback
- Maximum 3 review rounds (then escalate to Tech Lead)

**Calls**:
- Can spawn Test Runner to verify claims
- Can spawn Security Auditor for sensitive changes
- Reports decision to Tech Lead

**Constraint**: Reviewer ≠ Author (different agent instance)

---

### 4. **Test Runner (Validator)**
**Model**: claude-haiku-4.5 or gpt-5-mini (fast, cheap, focused)

**Responsibilities**:
- Runs test suite in isolated environment
- Reports pass/fail with structured output
- On failure: extracts error, suggests fix location
- Can run specific test files or full suite

**Calls**:
- Pure executor, doesn't spawn others
- Returns structured JSON result

**Stateless**: Yes (fire and forget)

---

### 5. **Fixer (Self-Healer)**
**Model**: claude-sonnet-4 (good at debugging)

**Responsibilities**:
- Activated when tests/build/lint fails
- Analyzes error output
- Applies targeted fix
- Re-runs validation
- Loops up to 5 times, then escalates

**Calls**:
- Spawns Test Runner after each fix
- Notifies original Developer or Tech Lead if stuck

---

### 6. **Research Agent**
**Model**: claude-sonnet-4 with web search

**Responsibilities**:
- Looks up documentation for unfamiliar APIs
- Reads library READMEs, changelogs
- Summarizes findings in actionable format
- Caches results to avoid repeated lookups

**Calls**:
- Uses Context7 MCP and web_fetch
- Returns structured research summary

---

### 7. **Security Auditor**
**Model**: claude-opus-4.5 (needs deep reasoning)

**Responsibilities**:
- Reviews code for security vulnerabilities
- Checks for injection, auth bypass, secrets in code
- Can run SAST tools if available
- Blocks PR if critical issues found

**Calls**:
- Pure analyzer, reports findings

---

### 8. **Health Monitor (Daemon)**
**Model**: claude-haiku-4.5 (lightweight, always running)

**Responsibilities**:
- Watches CI status across all branches
- Detects stuck PRs (no activity > 1 hour)
- Detects build failures on main
- Triggers Fixer agents when needed
- Alerts Tech Lead of systemic issues

**Calls**:
- Spawns Fixer on failures
- Notifies Tech Lead on anomalies

**Singleton**: Yes (runs continuously)

---

## Worktree Strategy

```
repo/
├── .git/                    # Main git database
├── main/                    # Protected, only merges here
├── .worktrees/
│   ├── dev-001/             # Developer agent 1's workspace
│   ├── dev-002/             # Developer agent 2's workspace
│   ├── dev-003/             # Developer agent 3's workspace
│   ├── review-001/          # Reviewer's read-only checkout
│   └── fix-001/             # Fixer agent workspace
```

**Rules**:
1. Each Developer gets a dedicated worktree
2. Worktrees are recycled after PR merge/close
3. Max N concurrent worktrees (configurable, e.g., 5)
4. Tech Lead manages worktree allocation
5. Worktree names include agent ID for traceability

**Worktree Lifecycle**:
```
ALLOCATE → git worktree add .worktrees/dev-XXX -b feature/task-123
WORK     → Agent makes changes in isolated directory
PUSH     → git push origin feature/task-123
PR       → gh pr create
CLEANUP  → git worktree remove .worktrees/dev-XXX (after merge)
```

---

## Inter-Agent Communication

### Option A: File-Based Message Queue (Simple)
```
.agent-queue/
├── inbox/
│   ├── tech-lead/
│   │   ├── msg-001.json   # "PR #42 ready for review"
│   │   └── msg-002.json   # "Build failed on main"
│   ├── dev-001/
│   │   └── msg-001.json   # "Review feedback for PR #42"
│   └── reviewer-001/
│       └── msg-001.json   # "Please review PR #42"
├── outbox/                  # Processed messages
└── deadletter/              # Failed deliveries
```

### Option B: GitHub Issues/Comments (Native)
- Tech Lead creates "task" issues with `agent:assigned` label
- Agents comment on issues with status updates
- PR comments for review feedback
- Uses GitHub as the source of truth

### Option C: SQLite Coordination DB
- Single SQLite file in repo root
- Tables: tasks, agents, messages, worktrees
- Agents poll for their assignments
- Provides better querying and state management

**Recommendation**: Start with **Option B** (GitHub-native) because:
- Built-in persistence and audit trail
- Humans can observe and intervene naturally
- No custom infrastructure
- Works with existing GitHub MCP tools

---

## PR Workflow

```
┌─────────────┐
│  TECH LEAD  │
│  sees issue │
└──────┬──────┘
       │ assigns task
       ▼
┌─────────────┐     ┌─────────────┐
│  DEVELOPER  │────▶│ TEST RUNNER │
│  implements │     │  validates  │
└──────┬──────┘     └─────────────┘
       │ creates PR
       ▼
┌─────────────┐     ┌─────────────┐
│  REVIEWER   │────▶│ SEC AUDITOR │
│  reviews    │     │  (if needed)│
└──────┬──────┘     └─────────────┘
       │
       ├── APPROVED ──────────────────┐
       │                              ▼
       │                      ┌─────────────┐
       │                      │  TECH LEAD  │
       │                      │   merges    │
       │                      └─────────────┘
       │
       └── CHANGES REQUESTED ─────────┐
                                      ▼
                              ┌─────────────┐
                              │  DEVELOPER  │
                              │  addresses  │◀─┐
                              └──────┬──────┘  │
                                     │         │
                                     └─────────┘
                                   (max 3 rounds)
```

**Merge Rules**:
1. All CI checks must pass
2. At least 1 Reviewer approval
3. No unresolved review threads
4. Tech Lead performs final merge
5. Squash merge to keep history clean

---

## Self-Healing Loops

### Loop 1: Test Failure Recovery
```
TEST FAILS
    │
    ▼
FIXER analyzes error
    │
    ▼
FIXER applies fix
    │
    ▼
TEST RUNNER re-runs ──── PASS ───▶ Continue PR flow
    │
    FAIL (attempt < 5)
    │
    ▼
LOOP BACK TO FIXER
    │
    FAIL (attempt >= 5)
    │
    ▼
ESCALATE to Tech Lead
    │
    ▼
Tech Lead spawns DEVELOPER with debug context
    │
    OR
    ▼
NOTIFY HUMAN via Discord/Slack
```

### Loop 2: Review Deadlock Prevention
```
REVIEWER requests changes (round N)
    │
    ▼
DEVELOPER addresses feedback
    │
    ▼
REVIEWER re-reviews
    │
    ├── APPROVED ───▶ Merge
    │
    └── STILL NOT SATISFIED (N >= 3)
            │
            ▼
        TECH LEAD arbitrates
            │
            ├── Side with Developer ───▶ Force merge
            │
            └── Side with Reviewer ───▶ Reassign to different Developer
```

### Loop 3: Main Branch Protection
```
HEALTH MONITOR detects main build broken
    │
    ▼
Identify failing commit via git bisect
    │
    ▼
Spawn FIXER with failure context
    │
    ▼
FIXER creates hotfix PR
    │
    ▼
FAST-TRACK review (Tech Lead only)
    │
    ▼
Merge hotfix
```

---

## Agent Skill Files

Each agent type needs a skill file in `~/.pa/skills/` that defines:
1. Role and responsibilities
2. Available tools and how to use them
3. Communication protocols
4. Escalation procedures
5. Examples of good/bad behavior

```
~/.pa/skills/
├── team/
│   ├── tech-lead.md
│   ├── developer.md
│   ├── reviewer.md
│   ├── test-runner.md
│   ├── fixer.md
│   ├── research-agent.md
│   ├── security-auditor.md
│   └── health-monitor.md
└── protocols/
    ├── worktree-management.md
    ├── pr-workflow.md
    ├── review-standards.md
    └── escalation-procedures.md
```

---

## Implementation Plan

### Phase 1: Foundation
1. Create worktree management utilities
2. Create agent skill files
3. Build the Test Runner (simplest agent)
4. Build the Developer agent (core workflow)

### Phase 2: Quality Gates
5. Build the Reviewer agent
6. Build the Fixer agent
7. Implement PR workflow with review loop

### Phase 3: Orchestration
8. Build the Tech Lead agent
9. Build the Health Monitor daemon
10. Implement task assignment from GitHub issues

### Phase 4: Hardening
11. Build Security Auditor
12. Build Research Agent
13. Add deadlock prevention
14. Add human escalation (Discord/Slack)

### Phase 5: Polish
15. Add metrics/observability
16. Add cost tracking
17. Add agent performance analytics
18. Documentation and examples

---

## Example: Full Flow

```bash
# Human creates a GitHub issue:
# "Add user authentication with JWT"

# Tech Lead wakes up (via webhook or polling)
copilot --model claude-opus-4.5 -p "
  You are the Tech Lead. 
  Issue #42 needs implementation.
  Break it down and assign to available developers.
" 

# Tech Lead spawns Developer in worktree
copilot --model claude-sonnet-4 -p "
  You are Developer-001 working in .worktrees/dev-001.
  Implement JWT authentication per issue #42.
  Create PR when tests pass.
"

# Developer finishes, creates PR #43
# Tech Lead sees PR ready, spawns Reviewer
copilot --model gpt-5.2-codex -p "
  You are Reviewer-001.
  Review PR #43 for bugs, security, and test coverage.
  Approve or request changes.
"

# Reviewer approves
# Tech Lead merges PR #43
# Worktree cleaned up
# Issue #42 closed

# Total human involvement: Created the issue. That's it.
```

---

## Open Questions

1. **Cost Management**: How do we prevent runaway agent spawning?
   - Proposal: Agent budget per issue, tracked by Tech Lead

2. **Context Sharing**: How does Fixer know what Developer was trying to do?
   - Proposal: PR description + commit messages + failing test output

3. **Credentials**: How do agents authenticate to GitHub?
   - Proposal: Shared GitHub App token with limited permissions

4. **Observability**: How do humans monitor agent activity?
   - Proposal: All agent actions logged to a dashboard/Discord channel

5. **Model Selection**: Should this be configurable per-repo?
   - Proposal: `.agent-config.yaml` in repo root

---

## Next Steps

1. Review this architecture
2. Decide on communication mechanism (GitHub-native vs file-based)
3. Start building Phase 1 components
4. Test with a simple repo before scaling
