import { spawn, ChildProcess } from "child_process";
import * as path from "path";
import * as os from "os";
import * as fs from "fs";
import * as net from "net";

const PA_DIR = path.join(os.homedir(), ".pa");
const BASE_CDP_PORT = 9222;
const MAX_CDP_PORT = 9322;

// Use existing Chrome User Data with the sageburke2026 profile
const CHROME_USER_DATA_DIR = path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "User Data");
const CHROME_PROFILE = "Profile 2"; // sageburke2026@gmail.com

// Port file to track which port PA's Chrome is using
const CDP_PORT_FILE = path.join(PA_DIR, "chrome-cdp-port.txt");

// Store the current session's port and process
let currentCdpPort: number | null = null;
let chromeProcess: ChildProcess | null = null;

/**
 * Check if a port is in use (has something listening)
 */
async function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, "127.0.0.1");
  });
}

/**
 * Check if a CDP port has a valid Chrome DevTools endpoint
 */
async function isCdpEndpoint(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1000),
    });
    const data = await response.json() as { Browser?: string };
    return data.Browser?.includes("Chrome") ?? false;
  } catch {
    return false;
  }
}

/**
 * Find PA's existing Chrome CDP instance using saved port file
 */
async function findPaCdp(): Promise<number | null> {
  try {
    if (fs.existsSync(CDP_PORT_FILE)) {
      const savedPort = parseInt(fs.readFileSync(CDP_PORT_FILE, "utf-8").trim(), 10);
      if (!isNaN(savedPort) && await isCdpEndpoint(savedPort)) {
        return savedPort;
      }
    }
  } catch {}
  return null;
}

/**
 * Save the CDP port for future sessions
 */
function saveCdpPort(port: number): void {
  fs.mkdirSync(PA_DIR, { recursive: true });
  fs.writeFileSync(CDP_PORT_FILE, String(port));
}

/**
 * Find an available port in the CDP range
 */
async function findAvailablePort(): Promise<number> {
  for (let port = BASE_CDP_PORT; port <= MAX_CDP_PORT; port++) {
    if (!(await isPortInUse(port))) {
      return port;
    }
  }
  throw new Error(`No available CDP ports in range ${BASE_CDP_PORT}-${MAX_CDP_PORT}`);
}

/**
 * Wait for CDP port to be ready
 */
async function waitForCdp(port: number, timeoutMs: number = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isCdpEndpoint(port)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/**
 * Launch Chrome with remote debugging enabled
 * Uses existing Chrome User Data with sageburke2026@gmail.com profile
 * Reuses existing PA Chrome instance if one is running
 */
export async function launchChrome(): Promise<number> {
  // If we already have a running instance from this session, return its port
  if (currentCdpPort !== null && await isCdpEndpoint(currentCdpPort)) {
    return currentCdpPort;
  }

  // Check for PA's existing Chrome CDP instance (from previous session)
  const existingPort = await findPaCdp();
  if (existingPort !== null) {
    currentCdpPort = existingPort;
    console.log(`🌐 Reusing Chrome (${CHROME_PROFILE}) on port ${existingPort}`);
    return existingPort;
  }

  // Find an available port and launch new instance
  const port = await findAvailablePort();

  // Chrome path on Windows
  const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

  // Launch Chrome with the sageburke2026 profile
  const chromeArgs = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${CHROME_USER_DATA_DIR}`,
    `--profile-directory=${CHROME_PROFILE}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];

  chromeProcess = spawn(chromePath, chromeArgs, {
    detached: true,
    stdio: "ignore",
  });
  chromeProcess.unref();

  // Wait for Chrome to start
  const ready = await waitForCdp(port, 15000);
  if (!ready) {
    throw new Error(`Chrome failed to start with remote debugging on port ${port}.`);
  }

  currentCdpPort = port;
  saveCdpPort(port);
  console.log(`🌐 Chrome launched on port ${port}`);
  return port;
}

/**
 * Get the current session's CDP port
 */
export function getCdpPort(): number {
  if (currentCdpPort === null) {
    throw new Error("Chrome has not been launched yet. Call launchChrome() first.");
  }
  return currentCdpPort;
}

/**
 * Get Chrome profile name
 */
export function getChromeProfile(): string {
  return CHROME_PROFILE;
}

/**
 * Close the Chrome instance
 */
export async function closeChrome(): Promise<void> {
  if (chromeProcess) {
    chromeProcess.kill();
    chromeProcess = null;
  }
  currentCdpPort = null;
}
