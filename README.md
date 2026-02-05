# PA - Personal Assistant

A simple autonomous personal assistant that communicates via Discord, manages email via Gmail API, can browse the web, has human-like persistent memory, and **learns new skills over time**.

## Features

- **Discord Chat** - Send messages to the agent via Discord DM
- **Gmail Integration** - Read, search, and send emails via Gmail API  
- **Browser Automation** - Navigate websites and perform web tasks
- **Human-like Memory** - Automatically remembers important information across sessions
- **Self-Learning Skills** - Creates reusable skills after completing challenging tasks
- **Persistent Sessions** - Resumes the same conversation across restarts (infinite sessions)
- **Email Polling** - Proactively notifies you of new emails (in daemon mode)

## Memory System

PA has organic, human-like memory that works automatically:

- **AUTO-RECALL**: Before every response, relevant memories are retrieved based on semantic similarity
- **AUTO-ENCODE**: After every response, important facts are extracted and stored
- **No explicit "remember" commands** - it just works like human memory

Examples of what gets remembered:
- Your preferences ("I prefer TypeScript")
- Facts about you ("I work at Acme Corp")
- Decisions made ("We decided to use PostgreSQL")
- Project context ("The deadline is Feb 10")

## Skill Learning System

PA learns from experience and creates reusable skills:

1. **Before a task** - Checks if it has a relevant skill
2. **During a task** - If no skill exists, figures it out
3. **After success** - If the task was challenging, creates a skill for next time

Skills are stored in `~/.pa/skills/` as markdown files and are available immediately without restart.

Example: After struggling to post to Slack via browser, PA might create a `slack-post-message.md` skill documenting the exact steps, so next time it's instant.

## Requirements

- **Bun** (or Node.js 20+)
- **GitHub Copilot subscription** (for Copilot SDK)
- **Google Chrome** installed
- **Discord Bot Token** (for daemon mode)
- **Gmail OAuth Credentials** (for email features)

*No external API keys needed for memory* - embeddings run locally using Hugging Face Transformers.js

## Installation

```bash
cd pa
npm install
```

## Usage

### Interactive Mode (Local TUI)

```bash
# Start interactive chat
bun run src/index.ts

# Or with an initial prompt
bun run src/index.ts "check my email"
```

### Daemon Mode (Discord Bot)

```bash
# Start as Discord bot daemon
bun run src/index.ts --daemon
```

The daemon:
- Listens for Discord DMs from the configured user
- Polls Gmail every 5 minutes for new emails
- Proactively notifies you of important messages

## Setup

### Discord Bot Setup

1. Create a Discord bot at https://discord.com/developers/applications
2. Enable `MESSAGE CONTENT INTENT` in Bot settings
3. Get the bot token
4. Save token to `~/.pa/discord-token.txt`
5. Invite bot to your server (or just DM it)
6. First DM to the bot will save your user ID

### Gmail Setup

1. Create OAuth credentials at https://console.cloud.google.com
2. Enable Gmail API
3. Download credentials JSON to `~/.pa/gmail-credentials.json`
4. Run the app - it will prompt for OAuth authorization
5. Token will be saved to `~/.pa/gmail-token.json`

## Tools (17 total)

| Tool | Description |
|------|-------------|
| `gmail_search` | Search emails with Gmail syntax |
| `gmail_read` | Read full email content |
| `gmail_send` | Send an email |
| `gmail_reply` | Reply to an email |
| `browser_open` | Launch Chrome browser |
| `browser_task` | Perform web task (natural language) |
| `discord_send` | Send Discord DM to owner |
| `note_save` | Save a note |
| `note_get` | Retrieve a note |
| `note_list` | List all notes |
| `memory_search` | Search long-term memory |
| `memory_stats` | Get memory statistics |
| `skill_list` | List learned skills |
| `skill_search` | Search for relevant skills |
| `skill_get` | Load a skill's instructions |
| `skill_save` | Save a new skill |
| `wait` | Wait N seconds |

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│   Discord   │────▶│   Agent AI   │────▶│   Tools     │
│   (input)   │◀────│   (Copilot)  │◀────│   (output)  │
└─────────────┘     └──────────────┘     └─────────────┘
                           │
                    ┌──────┼──────┐
                    │      │      │
               ┌────▼──┐ ┌─▼──┐ ┌─▼────┐
               │ Gmail │ │ 🧠 │ │Skills│
               │  API  │ │Mem │ │ .md  │
               └───────┘ └────┘ └──────┘
```

## Files

```
~/.pa/
├── discord-token.txt      # Discord bot token
├── discord-config.json    # Discord user ID (auto-saved)
├── gmail-credentials.json # Gmail OAuth credentials
├── gmail-token.json       # Gmail OAuth token (auto-saved)
├── gmail-polling.json     # Email polling state
├── memory.db              # SQLite vector database for long-term memory
├── notes.json             # Saved notes
├── prompt-history.json    # TUI input history
├── session-id.txt         # Persistent session ID (auto-saved)
└── skills/                # Learned skills (auto-created)
    ├── slack-post.md
    ├── twitter-dm.md
    └── ...
```

## License

MIT
