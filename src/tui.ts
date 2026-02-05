import * as readline from "readline";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const PA_DIR = path.join(os.homedir(), ".pa");
const HISTORY_FILE = path.join(PA_DIR, "prompt-history.json");
const MAX_HISTORY = 100;

// ANSI escape codes
const ESC = {
  clearLine: "\x1b[2K",
  cursorLeft: "\r",
};

// ANSI color codes
const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
};

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function loadHistory(): string[] {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf-8"));
    }
  } catch {}
  return [];
}

function saveHistory(history: string[]): void {
  try {
    if (!fs.existsSync(PA_DIR)) fs.mkdirSync(PA_DIR, { recursive: true });
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history.slice(-MAX_HISTORY)), "utf-8");
  } catch {}
}

export interface TUI {
  log: (text: string) => void;
  user: (text: string) => void;
  agent: (text: string) => void;
  agentDelta: (delta: string) => void;
  agentEnd: () => void;
  thinking: (text: string) => void;
  thinkingEnd: () => void;
  tool: (name: string, detail?: string) => void;
  toolDone: (name: string, success: boolean, result?: string) => void;
  status: (text: string) => void;
  error: (text: string) => void;
  onInput: (callback: (input: string) => void) => void;
  onAbort: (callback: () => void) => void;
  destroy: () => Promise<void>;
}

export async function createTUI(): Promise<TUI> {
  const history = loadHistory();
  
  let inputCallback: ((input: string) => void) | null = null;
  let abortCallback: (() => void) | null = null;
  
  // Streaming state
  let isStreaming = false;
  let isThinking = false;
  
  // Status/spinner state (for tools only now)
  let spinnerInterval: ReturnType<typeof setInterval> | null = null;
  let spinnerFrame = 0;
  let hasStatusLine = false;
  
  // Track if prompt should be shown
  let promptVisible = true;
  
  // Create readline interface
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    historySize: MAX_HISTORY,
    prompt: `${COLORS.green}❯ ${COLORS.reset}`,
  });
  
  // Load history into readline
  (rl as any).history = [...history].reverse();
  
  // Clear current line
  const clearLine = () => {
    process.stdout.write(`${ESC.cursorLeft}${ESC.clearLine}`);
  };
  
  // Show prompt
  const showPrompt = () => {
    if (promptVisible) {
      rl.prompt(true);
    }
  };
  
  // Print a line (clears any status, prints, restores prompt)
  const printLine = (text: string, addNewline = true) => {
    clearLine();
    hasStatusLine = false;
    process.stdout.write(text);
    if (addNewline) process.stdout.write("\n");
    showPrompt();
  };
  
  // Update status line (ephemeral, no newline)
  const setStatus = (text: string) => {
    clearLine();
    hasStatusLine = true;
    process.stdout.write(`${COLORS.dim}${text}${COLORS.reset}`);
  };
  
  // Start spinner (for tools)
  const startSpinner = (label: string) => {
    if (spinnerInterval) return;
    setStatus(`${SPINNER_FRAMES[0]} ${label}`);
    spinnerInterval = setInterval(() => {
      spinnerFrame = (spinnerFrame + 1) % SPINNER_FRAMES.length;
      setStatus(`${SPINNER_FRAMES[spinnerFrame]} ${label}`);
    }, 80);
  };
  
  const stopSpinner = () => {
    if (spinnerInterval) {
      clearInterval(spinnerInterval);
      spinnerInterval = null;
    }
    if (hasStatusLine) {
      clearLine();
      hasStatusLine = false;
    }
  };
  
  // Handle line input
  rl.on("line", (line: string) => {
    const trimmed = line.trim();
    if (trimmed && inputCallback) {
      history.push(trimmed);
      saveHistory(history);
      promptVisible = false; // Hide prompt while processing
      inputCallback(trimmed);
    } else {
      rl.prompt();
    }
  });
  
  rl.on("SIGINT", () => {
    if (abortCallback) {
      abortCallback();
    } else {
      process.stdout.write("\n");
      process.exit(0);
    }
  });
  
  rl.on("close", () => {
    process.exit(0);
  });
  
  // Show initial prompt
  rl.prompt();
  
  return {
    log: (text: string) => {
      stopSpinner();
      printLine(`${COLORS.gray}${text}${COLORS.reset}`);
    },

    user: (text: string) => {
      stopSpinner();
      promptVisible = false;
      printLine(`${COLORS.green}❯ ${text}${COLORS.reset}`);
    },

    agent: (text: string) => {
      stopSpinner();
      printLine(`${COLORS.blue}${text}${COLORS.reset}`);
      promptVisible = true;
      showPrompt();
    },

    agentDelta: (delta: string) => {
      stopSpinner();
      if (!isStreaming) {
        isStreaming = true;
        clearLine();
        hasStatusLine = false;
        process.stdout.write(COLORS.blue);
      }
      process.stdout.write(delta);
    },

    agentEnd: () => {
      if (isStreaming) {
        process.stdout.write(`${COLORS.reset}\n`);
        isStreaming = false;
      }
      promptVisible = true;
      showPrompt();
    },

    thinking: (text: string) => {
      // Stream thinking tokens as light grey text
      if (!isThinking) {
        isThinking = true;
        clearLine();
        hasStatusLine = false;
        process.stdout.write(COLORS.dim);
      }
      process.stdout.write(text);
    },

    thinkingEnd: () => {
      if (isThinking) {
        process.stdout.write(`${COLORS.reset}\n`);
        isThinking = false;
      }
    },

    tool: (name: string, _detail?: string) => {
      // End thinking text if active
      if (isThinking) {
        process.stdout.write(`${COLORS.reset}\n`);
        isThinking = false;
      }
      // Show tool as spinner
      const toolName = name && name !== "undefined" ? name : "working";
      startSpinner(toolName);
    },

    toolDone: (_name: string, success: boolean, result?: string) => {
      if (!success) {
        stopSpinner();
        const msg = result || "failed";
        printLine(`${COLORS.red}✗ ${msg}${COLORS.reset}`);
      }
      // Success is silent - spinner continues or stops on its own
    },

    status: (text: string) => {
      stopSpinner();
      printLine(`${COLORS.cyan}${text}${COLORS.reset}`);
    },

    error: (text: string) => {
      stopSpinner();
      printLine(`${COLORS.red}✗ ${text}${COLORS.reset}`);
      promptVisible = true;
      showPrompt();
    },

    onInput: (callback: (input: string) => void) => {
      inputCallback = callback;
    },

    onAbort: (callback: () => void) => {
      abortCallback = callback;
    },

    destroy: async () => {
      stopSpinner();
      rl.close();
    },
  };
}
