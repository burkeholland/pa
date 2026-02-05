#!/usr/bin/env node
/**
 * PA - Personal Assistant
 * 
 * A simple autonomous agent that:
 * - Chats via Discord
 * - Reads/sends email via Gmail API
 * - Uses the browser for everything else
 * - Has human-like persistent memory
 * - Learns and creates skills for repeated tasks
 */

// Bun compatibility: polyfill global.fetch for gaxios/googleapis
// Must run BEFORE any googleapis imports
// @ts-ignore
if (typeof globalThis.fetch !== 'undefined' && typeof global !== 'undefined') {
  // @ts-ignore  
  global.fetch = globalThis.fetch;
}

import { CopilotClient, type SessionEvent, type Tool } from "@github/copilot-sdk";
import * as path from "path";
import * as os from "os";
import * as fs from "fs";

import { getDiscordClient, isDiscordConfigured, DiscordMessage } from "./integrations/discord.js";
import { getGmailClient, isGmailConfigured, GmailMessage } from "./integrations/gmail.js";
import { launchChrome } from "./chrome.js";
import { createTUI, type TUI } from "./tui.js";
import { buildMemoryContext, extractAndStore, getMemoryStats, listRecentMemories, closeMemory } from "./memory.js";
import { listSkills, searchSkills, getSkill, saveSkill, getSkillsDir, buildSkillsContext } from "./skills.js";
import { 
  listProfiles, 
  openBrowserWithProfile, 
  saveSession, 
  getActiveProfile,
  profileExists,
  DEFAULT_PROFILE
} from "./browser-profiles.js";

const PA_DIR = path.join(os.homedir(), ".pa");
const NOTES_FILE = path.join(PA_DIR, "notes.json");
const POLLING_STATE_FILE = path.join(PA_DIR, "gmail-polling.json");
const SESSION_ID_FILE = path.join(PA_DIR, "session-id.txt");
const SYSTEM_PROMPT_FILE = path.join(process.cwd(), "system-prompt.md");

// Load user-configurable system prompt
function loadSystemPrompt(): string {
  try {
    if (fs.existsSync(SYSTEM_PROMPT_FILE)) {
      return fs.readFileSync(SYSTEM_PROMPT_FILE, "utf-8");
    }
  } catch {}
  return "You are PA, a personal assistant.";
}

// =============================================================================
// SESSION PERSISTENCE
// =============================================================================

function getSavedSessionId(): string | null {
  try {
    if (fs.existsSync(SESSION_ID_FILE)) {
      return fs.readFileSync(SESSION_ID_FILE, "utf-8").trim() || null;
    }
  } catch {}
  return null;
}

function saveSessionId(sessionId: string): void {
  fs.mkdirSync(PA_DIR, { recursive: true });
  fs.writeFileSync(SESSION_ID_FILE, sessionId, "utf-8");
}

// =============================================================================
// NOTES (Simple Key-Value Store)
// =============================================================================

interface Notes {
  [key: string]: { value: string; savedAt: string };
}

function loadNotes(): Notes {
  try {
    if (fs.existsSync(NOTES_FILE)) {
      return JSON.parse(fs.readFileSync(NOTES_FILE, "utf-8"));
    }
  } catch {}
  return {};
}

function saveNotes(notes: Notes): void {
  fs.mkdirSync(PA_DIR, { recursive: true });
  fs.writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2));
}

// =============================================================================
// GMAIL POLLING
// =============================================================================

interface PollingState {
  lastCheckAt: string | null;
  seenIds: string[];
}

function loadPollingState(): PollingState {
  try {
    if (fs.existsSync(POLLING_STATE_FILE)) {
      return JSON.parse(fs.readFileSync(POLLING_STATE_FILE, "utf-8"));
    }
  } catch {}
  return { lastCheckAt: null, seenIds: [] };
}

function savePollingState(state: PollingState): void {
  fs.mkdirSync(PA_DIR, { recursive: true });
  fs.writeFileSync(POLLING_STATE_FILE, JSON.stringify(state, null, 2));
}

async function checkForNewEmails(onNewEmail: (msg: GmailMessage) => void): Promise<void> {
  if (!await isGmailConfigured()) return;
  
  const state = loadPollingState();
  const gmail = await getGmailClient();
  
  try {
    const messages = await gmail.getUnreadMessages(10);
    const newMessages = messages.filter(m => !state.seenIds.includes(m.id));
    
    for (const msg of newMessages) {
      state.seenIds.push(msg.id);
      onNewEmail(msg);
    }
    
    // Keep only last 100 seen IDs
    if (state.seenIds.length > 100) {
      state.seenIds = state.seenIds.slice(-100);
    }
    
    state.lastCheckAt = new Date().toISOString();
    savePollingState(state);
  } catch (error: any) {
    console.error("Email polling error:", error.message);
  }
}

// =============================================================================
// TOOLS
// =============================================================================

function createTools(
  ensureBrowser: () => Promise<number>,
  sendDiscord: (msg: string) => Promise<void>
): Tool<any>[] {
  return [
    // === Gmail Tools ===
    {
      name: "gmail_search",
      description: "Search emails. Use Gmail search syntax (from:, to:, subject:, is:unread, etc.)",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Gmail search query" },
          limit: { type: "number", description: "Max results (default 10)" },
        },
        required: ["query"],
      },
      handler: async (args: any) => {
        try {
          const { query, limit = 10 } = args;
          const gmail = await getGmailClient();
          const messages = await gmail.search(query, limit);
          if (messages.length === 0) return "No emails found.";
          return messages.map((m: GmailMessage) => 
            `[${m.id}] ${m.isUnread ? "●" : "○"} ${m.from} - ${m.subject}\n  ${m.snippet}`
          ).join("\n\n");
        } catch (error: any) {
          return `Gmail error: ${error.message}`;
        }
      },
    },
    
    {
      name: "gmail_read",
      description: "Read the full content of an email by ID",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Email message ID" },
        },
        required: ["id"],
      },
      handler: async (args: any) => {
        const { id } = args;
        const gmail = await getGmailClient();
        const msg = await gmail.getMessage(id);
        if (!msg) return "Email not found.";
        return `From: ${msg.from}\nTo: ${msg.to}\nDate: ${msg.date}\nSubject: ${msg.subject}\n\n${msg.body}`;
      },
    },
    
    {
      name: "gmail_send",
      description: "Send an email",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient email address" },
          subject: { type: "string", description: "Email subject" },
          body: { type: "string", description: "Email body text" },
        },
        required: ["to", "subject", "body"],
      },
      handler: async (args: any) => {
        const { to, subject, body } = args;
        const gmail = await getGmailClient();
        const id = await gmail.sendMessage(to, subject, body);
        return `Email sent (ID: ${id})`;
      },
    },
    
    {
      name: "gmail_reply",
      description: "Reply to an email",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Message ID to reply to" },
          body: { type: "string", description: "Reply body text" },
        },
        required: ["id", "body"],
      },
      handler: async (args: any) => {
        const { id, body } = args;
        const gmail = await getGmailClient();
        const replyId = await gmail.replyToMessage(id, body);
        return `Reply sent (ID: ${replyId})`;
      },
    },

    // === Browser Tools ===
    {
      name: "browser_open",
      description: "Launch Chrome browser. Call before any browser task.",
      parameters: { type: "object", properties: {}, required: [] },
      handler: async () => {
        const port = await ensureBrowser();
        return `Browser ready on CDP port ${port}`;
      },
    },
    
    {
      name: "browser_task",
      description: "Perform a browser task. Describe what you want to do in natural language. The agent-browser skill will handle it.",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "What to do (e.g., 'go to amazon.com and search for mac mini')" },
        },
        required: ["task"],
      },
      handler: async (args: any) => {
        await ensureBrowser();
        return `[BROWSER_TASK] ${args.task}`;
      },
    },

    // === Discord Tools ===
    {
      name: "discord_send",
      description: "Send a message to Burke via Discord DM",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "Message to send" },
        },
        required: ["message"],
      },
      handler: async (args: any) => {
        await sendDiscord(args.message);
        return "Message sent to Discord.";
      },
    },

    // === Memory Tools ===
    {
      name: "note_save",
      description: "Save a note for later reference",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Short key/name for the note" },
          value: { type: "string", description: "Content to save" },
        },
        required: ["key", "value"],
      },
      handler: async (args: any) => {
        const notes = loadNotes();
        notes[args.key] = { value: args.value, savedAt: new Date().toISOString() };
        saveNotes(notes);
        return `Note saved: ${args.key}`;
      },
    },
    
    {
      name: "note_get",
      description: "Retrieve a saved note",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Key of the note to retrieve" },
        },
        required: ["key"],
      },
      handler: async (args: any) => {
        const notes = loadNotes();
        if (!notes[args.key]) return `No note found for key: ${args.key}`;
        return `${args.key}: ${notes[args.key].value} (saved ${notes[args.key].savedAt})`;
      },
    },
    
    {
      name: "note_list",
      description: "List all saved notes",
      parameters: { type: "object", properties: {}, required: [] },
      handler: async () => {
        const notes = loadNotes();
        const keys = Object.keys(notes);
        if (keys.length === 0) return "No notes saved.";
        return keys.map(k => `- ${k}: ${notes[k].value.slice(0, 50)}...`).join("\n");
      },
    },

    // === Memory Tools ===
    {
      name: "memory_search",
      description: "Search your long-term memory for relevant information. Memory is searched automatically, but you can also search explicitly.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to search for in memory" },
        },
        required: ["query"],
      },
      handler: async (args: any) => {
        const { recall } = await import("./memory.js");
        const memories = await recall(args.query, 10);
        if (memories.length === 0) return "No relevant memories found.";
        return memories
          .filter(m => m.similarity > 0.3)
          .map(m => `- ${m.text} (${Math.round(m.similarity * 100)}% match)`)
          .join("\n");
      },
    },
    
    {
      name: "memory_stats",
      description: "Get statistics about your memory (how many facts stored, etc.)",
      parameters: { type: "object", properties: {}, required: [] },
      handler: async () => {
        const stats = getMemoryStats();
        const recent = listRecentMemories(5);
        let result = `Total memories: ${stats.totalMemories}\nDatabase size: ${Math.round(stats.dbSizeBytes / 1024)} KB`;
        if (recent.length > 0) {
          result += `\n\nRecent memories:\n${recent.map(m => `- ${m.text}`).join("\n")}`;
        }
        return result;
      },
    },

    // === Skill Tools ===
    {
      name: "skill_list",
      description: "List all skills you have learned. Skills are reusable procedures for tasks you've done before.",
      parameters: { type: "object", properties: {}, required: [] },
      handler: async () => {
        const skills = listSkills();
        if (skills.length === 0) {
          return "No skills learned yet. After successfully completing a challenging task, consider creating a skill using the skill-creator skill.";
        }
        return `${skills.length} skills available:\n${skills.map(s => `- **${s.name}**: ${s.description || "(no description)"}`).join("\n")}\n\nUse skill_get to load a skill's instructions.`;
      },
    },
    
    {
      name: "skill_search",
      description: "Search for relevant skills by describing what you want to do",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What you want to do (e.g., 'post to slack', 'upload to drive')" },
        },
        required: ["query"],
      },
      handler: async (args: any) => {
        const skills = await searchSkills(args.query);
        if (skills.length === 0) {
          return "No matching skills found. You may need to figure this out and then create a skill for next time.";
        }
        return `Found ${skills.length} relevant skill(s):\n${skills.map(s => `- **${s.name}**: ${s.description}`).join("\n")}\n\nUse skill_get to load full instructions.`;
      },
    },
    
    {
      name: "skill_get",
      description: "Load a skill's full instructions by name",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Name of the skill to load" },
        },
        required: ["name"],
      },
      handler: async (args: any) => {
        const skill = getSkill(args.name);
        if (!skill) {
          return `Skill "${args.name}" not found. Use skill_list to see available skills.`;
        }
        return `# Skill: ${skill.name}\n\n${skill.content}`;
      },
    },
    
    {
      name: "skill_save",
      description: "Save a new skill after learning how to do something. Use this after successfully completing a challenging task.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short name for the skill (e.g., 'slack-post-message')" },
          content: { type: "string", description: "Full skill content in markdown format" },
        },
        required: ["name", "content"],
      },
      handler: async (args: any) => {
        const filePath = saveSkill(args.name, args.content);
        return `Skill saved: ${filePath}\n\nThis skill is now available for future tasks.`;
      },
    },

    // === Browser Profile Tools ===
    {
      name: "browser_profile_list",
      description: "List all saved browser profiles with authentication sessions",
      parameters: { type: "object", properties: {}, required: [] },
      handler: async () => {
        const profiles = listProfiles();
        if (profiles.length === 0) {
          return "No browser profiles saved yet. Use browser_profile_open to create one.";
        }
        const active = getActiveProfile();
        return profiles.map(p => 
          `${p.name === active ? "● " : "○ "}${p.name}\n  Last used: ${p.lastUsedAt}`
        ).join("\n");
      },
    },
    
    {
      name: "browser_profile_open",
      description: "Open browser with a saved profile (preserves logged-in sessions). Uses sageburke2026@gmail.com by default.",
      parameters: {
        type: "object",
        properties: {
          profile: { type: "string", description: `Profile name (default: ${DEFAULT_PROFILE})` },
          url: { type: "string", description: "URL to open (default: about:blank)" },
          headed: { type: "boolean", description: "Show browser window (default: true)" },
        },
        required: [],
      },
      handler: async (args: any) => {
        const { profile = DEFAULT_PROFILE, url = "about:blank", headed = true } = args;
        const result = await openBrowserWithProfile(profile, url, headed);
        return result.message;
      },
    },
    
    {
      name: "browser_profile_save",
      description: "Save current browser session (cookies, localStorage) to the active profile",
      parameters: {
        type: "object",
        properties: {
          profile: { type: "string", description: `Profile name (default: ${DEFAULT_PROFILE})` },
        },
        required: [],
      },
      handler: async (args: any) => {
        const profile = args.profile || getActiveProfile();
        if (!profileExists(profile)) {
          return `Profile not found: ${profile}. Open the browser first to create it.`;
        }
        const result = await saveSession(profile);
        return result.message;
      },
    },

    // === Utility Tools ===
    {
      name: "wait",
      description: "Wait for a specified number of seconds",
      parameters: {
        type: "object",
        properties: {
          seconds: { type: "number", description: "Seconds to wait" },
        },
        required: ["seconds"],
      },
      handler: async (args: any) => {
        await new Promise(r => setTimeout(r, args.seconds * 1000));
        return `Waited ${args.seconds} seconds.`;
      },
    },
  ];
}

// =============================================================================
// INTERACTIVE MODE (TUI)
// =============================================================================

async function runInteractive(initialPrompt?: string): Promise<void> {
  const tui = await createTUI();
  
  tui.status("Starting PA...");
  
  // Browser on-demand
  let browserPort: number | null = null;
  const ensureBrowser = async (): Promise<number> => {
    if (browserPort) return browserPort;
    tui.status("Launching Chrome...");
    browserPort = await launchChrome();
    tui.status(`Chrome ready on port ${browserPort}`);
    return browserPort;
  };
  
  // Discord stub for interactive mode (not connected)
  const sendDiscord = async (msg: string) => {
    tui.log(`[Discord would send]: ${msg}`);
  };
  
  // Get tools
  const tools = createTools(ensureBrowser, sendDiscord);
  
  // Build system prompt from file + dynamic context
  const gmailConfigured = await isGmailConfigured();
  const skillsContext = buildSkillsContext();
  const basePrompt = loadSystemPrompt();
  
  const systemPrompt = `${basePrompt}

## Current Status
- Gmail: ${gmailConfigured ? "Connected" : "Not configured"}
- Browser: Available on demand
- Skills: ${listSkills().length} learned
${skillsContext}
`;

  // Create Copilot client
  const client = new CopilotClient();
  await client.start();

  // Session management with auto-reconnect
  let session: any = null;
  let currentSessionId: string | null = getSavedSessionId();
  
  // Event handler setup (reused for both new and resumed sessions)
  const attachEventHandler = () => {
    session.on((event: SessionEvent) => {
      handleTUIEvent(event, tui);
      if (event.type === "assistant.message") {
        lastAssistantResponse = event.data.content;
        if (lastUserInput && lastAssistantResponse) {
          extractAndStore(lastUserInput, lastAssistantResponse)
            .then(stored => {
              if (stored.length > 0) {
                tui.log(`[Memory: stored ${stored.length} fact(s)]`);
              }
            })
            .catch(() => {});
        }
      }
    });
  };
  
  // Resume existing session (preferred - maintains context)
  const resumeSession = async (sessionId: string): Promise<boolean> => {
    try {
      tui.status(`Resuming session ${sessionId.slice(0, 8)}...`);
      session = await client.resumeSession(sessionId, {
        tools,
        streaming: true,
        skillDirectories: [getSkillsDir()],
      });
      currentSessionId = sessionId;
      attachEventHandler();
      tui.status("Session resumed.");
      return true;
    } catch (error: any) {
      tui.log(`Could not resume: ${error.message}`);
      return false;
    }
  };
  
  // Create new session (only when no session exists to resume)
  const createNewSession = async () => {
    tui.status("Creating new session...");
    session = await client.createSession({
      model: "claude-opus-4.5",
      systemMessage: { mode: "replace", content: systemPrompt },
      skillDirectories: [getSkillsDir()],
      tools,
      streaming: true,
      infiniteSessions: { enabled: true },
    });
    currentSessionId = session.sessionId;
    saveSessionId(session.sessionId);
    attachEventHandler();
    tui.status(`New session: ${session.sessionId.slice(0, 8)}`);
    return session;
  };
  
  // Try to resume existing session, or create new one
  if (currentSessionId) {
    const resumed = await resumeSession(currentSessionId);
    if (!resumed) {
      await createNewSession();
    }
  } else {
    await createNewSession();
  }
  
  // Track last assistant response for memory extraction
  let lastUserInput = "";
  let lastAssistantResponse = "";
  
  // Helper to send with auto-reconnect on session expiry
  const sendWithRetry = async (prompt: string): Promise<void> => {
    try {
      await session.sendAndWait({ prompt }, 600000);
    } catch (error: any) {
      // Check if session expired
      if (error.message?.includes("Session not found") || error.message?.includes("session")) {
        tui.log("Session disconnected, attempting to resume...");
        
        // Always try to resume the SAME session first (preserves context)
        if (currentSessionId) {
          const resumed = await resumeSession(currentSessionId);
          if (resumed) {
            // Retry with resumed session
            await session.sendAndWait({ prompt }, 600000);
            return;
          }
        }
        
        // Only create new session as last resort (loses context)
        tui.log("Could not resume, creating new session (context will be lost)");
        await createNewSession();
        // Retry the request
        await session.sendAndWait({ prompt }, 600000);
      } else {
        throw error;
      }
    }
  };
  
  // Show memory stats on startup
  try {
    const stats = getMemoryStats();
    if (stats.totalMemories > 0) {
      tui.status(`Ready. ${stats.totalMemories} memories loaded. Type a message or Ctrl+C to exit.`);
    } else {
      tui.status("Ready. Type a message or press Ctrl+C to exit.");
    }
  } catch {
    tui.status("Ready. Type a message or press Ctrl+C to exit.");
  }
  
  // Handle user input with AUTO-RECALL
  tui.onInput(async (input: string) => {
    // Don't echo - readline already shows what user typed
    lastUserInput = input;
    lastAssistantResponse = "";
    
    try {
      // AUTO-RECALL: Get relevant memories and inject into prompt
      let memoryContext = "";
      try {
        memoryContext = await buildMemoryContext(input);
      } catch (e) {
        // Memory system may not be initialized - continue without it
      }
      
      // If we have memories, prepend to the user's message
      const promptWithMemory = memoryContext 
        ? `${memoryContext}\n\nUser message: ${input}`
        : input;
      
      await sendWithRetry(promptWithMemory);
    } catch (error: any) {
      tui.error(error.message);
    }
  });
  
  // Handle initial prompt if provided
  if (initialPrompt) {
    tui.user(initialPrompt);
    lastUserInput = initialPrompt;
    
    try {
      let memoryContext = "";
      try {
        memoryContext = await buildMemoryContext(initialPrompt);
      } catch {}
      
      const promptWithMemory = memoryContext 
        ? `${memoryContext}\n\nUser message: ${initialPrompt}`
        : initialPrompt;
      
      await sendWithRetry(promptWithMemory);
    } catch (error: any) {
      tui.error(error.message);
    }
  }
}

// Track streaming state to avoid duplicate output
let isCurrentlyStreaming = false;

function handleTUIEvent(event: SessionEvent, tui: TUI): void {
  switch (event.type) {
    case "assistant.turn_start":
      tui.thinking("");
      isCurrentlyStreaming = false;
      break;
      
    case "assistant.reasoning_delta":
      tui.thinking(event.data.deltaContent);
      break;
      
    case "assistant.turn_end":
      tui.thinkingEnd();
      break;
      
    case "assistant.message":
      // Skip if we already streamed this message via deltas
      if (!isCurrentlyStreaming) {
        tui.agent(event.data.content);
      } else {
        tui.agentEnd();
      }
      isCurrentlyStreaming = false;
      break;
      
    case "assistant.message_delta":
      isCurrentlyStreaming = true;
      tui.agentDelta(event.data.deltaContent);
      break;
      
    case "tool.execution_start":
      tui.tool(event.data.toolName, JSON.stringify(event.data.arguments || {}).slice(0, 50));
      break;
      
    case "tool.execution_complete":
      tui.toolDone(event.data.toolCallId, event.data.success, event.data.result?.content?.slice(0, 100));
      break;
      
    case "session.error":
      tui.error(event.data.message);
      break;
  }
}

// =============================================================================
// DAEMON MODE (Discord)
// =============================================================================

async function runDaemon(): Promise<void> {
  console.log("🤖 PA Daemon starting...");
  
  // Check Discord is configured
  if (!await isDiscordConfigured()) {
    console.error("❌ Discord not configured. Create ~/.pa/discord-token.txt with your bot token.");
    process.exit(1);
  }
  
  // Connect to Discord
  console.log("📡 Connecting to Discord...");
  const discord = await getDiscordClient();
  
  if (!discord.isReady()) {
    console.error("❌ Discord failed to connect.");
    process.exit(1);
  }
  
  console.log("✅ Discord connected");
  
  // Browser on-demand
  let browserPort: number | null = null;
  const ensureBrowser = async (): Promise<number> => {
    if (browserPort) return browserPort;
    console.log("🌐 Launching Chrome...");
    browserPort = await launchChrome();
    console.log(`✅ Chrome ready on port ${browserPort}`);
    return browserPort;
  };
  
  // Discord send helper
  const sendDiscord = async (msg: string) => {
    await discord.sendDM(msg);
  };
  
  // Get tools
  const tools = createTools(ensureBrowser, sendDiscord);
  
  // Build system prompt from file + dynamic context
  const gmailConfigured = await isGmailConfigured();
  const skillsContext = buildSkillsContext();
  const basePrompt = loadSystemPrompt();
  
  const systemPrompt = `${basePrompt}

## Current Status
- Gmail: ${gmailConfigured ? "Connected" : "Not configured"}
- Browser: Available on demand
- Discord: Connected
- Skills: ${listSkills().length} learned
${skillsContext}
`;

  // Create Copilot client
  const client = new CopilotClient();
  await client.start();

  // Session management with auto-reconnect
  let session: any = null;
  let currentSessionId: string | null = getSavedSessionId();
  
  // Track conversation for memory extraction
  let lastUserInput = "";
  let lastAssistantResponse = "";
  
  // Event handler setup
  const attachEventHandler = () => {
    session.on((event: SessionEvent) => {
      handleDaemonEvent(event);
      if (event.type === "assistant.message") {
        lastAssistantResponse = event.data.content;
        if (lastUserInput && lastAssistantResponse) {
          extractAndStore(lastUserInput, lastAssistantResponse)
            .then(stored => {
              if (stored.length > 0) {
                console.log(`🧠 Memory: stored ${stored.length} fact(s)`);
              }
            })
            .catch(() => {});
        }
      }
    });
  };
  
  // Resume existing session
  const resumeSession = async (sessionId: string): Promise<boolean> => {
    try {
      console.log(`📂 Resuming session ${sessionId.slice(0, 8)}...`);
      session = await client.resumeSession(sessionId, {
        tools,
        streaming: true,
        skillDirectories: [getSkillsDir()],
      });
      currentSessionId = sessionId;
      attachEventHandler();
      console.log("✅ Session resumed");
      return true;
    } catch (error: any) {
      console.log(`⚠️ Could not resume: ${error.message}`);
      return false;
    }
  };
  
  // Create new session
  const createNewSession = async () => {
    console.log("📂 Creating new session...");
    session = await client.createSession({
      model: "claude-opus-4.5",
      systemMessage: { mode: "replace", content: systemPrompt },
      skillDirectories: [getSkillsDir()],
      tools,
      streaming: true,
      infiniteSessions: { enabled: true },
    });
    currentSessionId = session.sessionId;
    saveSessionId(session.sessionId);
    attachEventHandler();
    console.log(`✅ New session: ${session.sessionId.slice(0, 8)}`);
    return session;
  };
  
  // Helper to send with auto-reconnect
  const sendWithRetry = async (prompt: string): Promise<void> => {
    try {
      await session.sendAndWait({ prompt }, 600000);
    } catch (error: any) {
      if (error.message?.includes("Session not found") || error.message?.includes("session")) {
        console.log("🔄 Session disconnected, attempting to resume...");
        if (currentSessionId) {
          const resumed = await resumeSession(currentSessionId);
          if (resumed) {
            await session.sendAndWait({ prompt }, 600000);
            return;
          }
        }
        console.log("⚠️ Could not resume, creating new session");
        await createNewSession();
        await session.sendAndWait({ prompt }, 600000);
      } else {
        throw error;
      }
    }
  };
  
  // Initialize session
  if (currentSessionId) {
    const resumed = await resumeSession(currentSessionId);
    if (!resumed) {
      await createNewSession();
    }
  } else {
    await createNewSession();
  }
  
  // Show memory stats
  try {
    const stats = getMemoryStats();
    console.log(`🧠 ${stats.totalMemories} memories loaded`);
  } catch {}
  
  console.log(`🔧 ${tools.length} tools registered`);
  
  // Handle Discord messages with AUTO-RECALL
  discord.onMessage(async (msg: DiscordMessage) => {
    console.log(`📨 Discord: ${msg.author}: ${msg.content}`);
    lastUserInput = msg.content;
    lastAssistantResponse = "";
    
    try {
      // AUTO-RECALL: Get relevant memories
      let memoryContext = "";
      try {
        memoryContext = await buildMemoryContext(msg.content);
        if (memoryContext) {
          console.log("🧠 Retrieved relevant memories");
        }
      } catch {}
      
      const promptWithMemory = memoryContext 
        ? `${memoryContext}\n\nUser message: ${msg.content}`
        : msg.content;
      
      await sendWithRetry(promptWithMemory);
    } catch (error: any) {
      console.error("Chat error:", error.message);
      await sendDiscord(`❌ Error: ${error.message}`);
    }
  });
  
  // Start email polling (every 5 minutes)
  if (gmailConfigured) {
    console.log("📧 Starting email polling (every 5 min)...");
    
    const pollEmails = async () => {
      await checkForNewEmails(async (msg) => {
        console.log(`📬 New email: ${msg.subject}`);
        
        const prompt = `New email received:\nFrom: ${msg.from}\nSubject: ${msg.subject}\nSnippet: ${msg.snippet}\n\nNotify Burke and summarize.`;
        lastUserInput = prompt;
        
        try {
          await sendWithRetry(prompt);
        } catch (error: any) {
          console.error("Email handling error:", error.message);
        }
      });
    };
    
    await pollEmails();
    setInterval(pollEmails, 5 * 60 * 1000);
  }
  
  // Graceful shutdown
  process.on("SIGTERM", async () => {
    console.log("Shutting down...");
    closeMemory();
    await discord.destroy();
    await client.stop();
    process.exit(0);
  });
  
  process.on("SIGINT", async () => {
    console.log("Shutting down...");
    closeMemory();
    await discord.destroy();
    await client.stop();
    process.exit(0);
  });
  
  console.log("🚀 PA Daemon running. Waiting for Discord messages...");
}

function handleDaemonEvent(event: SessionEvent): void {
  switch (event.type) {
    case "assistant.turn_start":
    case "assistant.reasoning_delta":
    case "assistant.turn_end":
      // Skip thinking spinner in daemon mode (console-based)
      break;
      
    case "assistant.message":
      console.log(`🤖 ${event.data.content}`);
      break;
      
    case "tool.execution_start":
      console.log(`🔧 Tool: ${event.data.toolName}`);
      break;
      
    case "tool.execution_complete":
      console.log(`${event.data.success ? "✅" : "❌"} ${event.data.result?.content?.slice(0, 100) || ""}`);
      break;
      
    case "session.error":
      console.error(`❌ Error: ${event.data.message}`);
      break;
  }
}

// =============================================================================
// MAIN
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  
  // Check for daemon mode
  if (args.includes("--daemon") || args.includes("-d")) {
    await runDaemon();
    return;
  }
  
  // Interactive mode
  const prompt = args.filter(a => !a.startsWith("-")).join(" ") || undefined;
  await runInteractive(prompt);
}

main().catch(console.error);
