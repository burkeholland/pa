# PA Project - Copilot Instructions

## Project Overview

PA is an autonomous personal assistant CLI built with:
- **Runtime**: Bun (TypeScript)
- **AI**: GitHub Copilot SDK
- **UI**: OpenTUI terminal framework

## Critical Rule: Self-Extension

**NEVER modify `src/` to add new functionality.**

When the agent needs new capabilities, it creates tools and skills in `~/.pa/`:

### Adding New Functionality

1. **FIRST: Use `find-skills`** to search for existing skills before creating
2. **If no skill exists**: Use `skill-creator` to create one in `~/.pa/skills/`
3. **Skills go in**: `~/.pa/skills/<skill-name>/SKILL.md`
4. **CLI tools go in**: `~/.pa/tools/<tool-name>/index.ts`
5. **All tools MUST be TypeScript** - never Python or other runtimes

### Why This Matters

- `src/` is the core agent code - it should rarely change
- `~/.pa/skills/` is auto-discovered by the SDK
- `~/.pa/tools/` contains CLI utilities the agent can invoke
- This separation keeps the agent self-extending without code changes

## File Locations

| Type | Location | Discovery |
|------|----------|-----------|
| Core agent code | `src/` | Static |
| Project skills | `.github/skills/` | SDK auto-loads |
| User skills | `~/.pa/skills/` | SDK auto-loads |
| User tools (CLIs) | `~/.pa/tools/` | Agent runs via `bun run` |
| Memory | `.copilot/memory/` | Agent reads/writes |

### Tool Structure Options

Tools can be either:
1. **Single file**: `~/.pa/tools/my-tool.ts`
2. **Directory with deps**: `~/.pa/tools/my-tool/index.ts` + `package.json`

## Development

```bash
bun install      # Install dependencies
bun run dev      # Run in development mode
bun run build    # Build for production
```