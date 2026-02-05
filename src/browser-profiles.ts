/**
 * Browser Profile Management for agent-browser
 * 
 * Manages persistent browser profiles with saved authentication sessions.
 * Profiles are stored in ~/.pa/browser-profiles/<profile-name>/
 */

import * as path from "path";
import * as os from "os";
import * as fs from "fs";
import { spawn } from "child_process";

const PA_DIR = path.join(os.homedir(), ".pa");
const PROFILES_DIR = path.join(PA_DIR, "browser-profiles");
const ACTIVE_PROFILE_FILE = path.join(PA_DIR, "active-browser-profile.txt");

// Default profile - always use this unless explicitly overridden
export const DEFAULT_PROFILE = "sageburke2026@gmail.com";

export interface BrowserProfile {
  name: string;
  path: string;
  createdAt: string;
  lastUsedAt: string;
}

/**
 * Get the profiles directory
 */
export function getProfilesDir(): string {
  fs.mkdirSync(PROFILES_DIR, { recursive: true });
  return PROFILES_DIR;
}

/**
 * Get path to a specific profile
 */
export function getProfilePath(profileName: string): string {
  return path.join(getProfilesDir(), profileName);
}

/**
 * List all available browser profiles
 */
export function listProfiles(): BrowserProfile[] {
  const profilesDir = getProfilesDir();
  
  try {
    const entries = fs.readdirSync(profilesDir, { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory())
      .map(e => {
        const profilePath = path.join(profilesDir, e.name);
        const stats = fs.statSync(profilePath);
        return {
          name: e.name,
          path: profilePath,
          createdAt: stats.birthtime.toISOString(),
          lastUsedAt: stats.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  } catch {
    return [];
  }
}

/**
 * Check if a profile exists
 */
export function profileExists(profileName: string): boolean {
  return fs.existsSync(getProfilePath(profileName));
}

/**
 * Get the currently active profile name (defaults to DEFAULT_PROFILE)
 */
export function getActiveProfile(): string {
  try {
    if (fs.existsSync(ACTIVE_PROFILE_FILE)) {
      const profile = fs.readFileSync(ACTIVE_PROFILE_FILE, "utf-8").trim();
      if (profile) return profile;
    }
  } catch {}
  return DEFAULT_PROFILE;
}

/**
 * Set the active profile
 */
export function setActiveProfile(profileName: string): void {
  fs.mkdirSync(PA_DIR, { recursive: true });
  fs.writeFileSync(ACTIVE_PROFILE_FILE, profileName);
}

/**
 * Close any running agent-browser daemon
 */
export async function closeBrowser(): Promise<void> {
  return new Promise((resolve) => {
    const proc = spawn("agent-browser", ["close"], { shell: true });
    proc.on("close", () => resolve());
    proc.on("error", () => resolve());
  });
}

/**
 * Open browser with a specific profile
 * 
 * @param profileName - Name of the profile (e.g., "sageburke2026@gmail.com")
 * @param url - URL to open (default: about:blank)
 * @param headed - Whether to show the browser window (default: true)
 */
export async function openBrowserWithProfile(
  profileName: string,
  url: string = "about:blank",
  headed: boolean = true
): Promise<{ success: boolean; message: string }> {
  const profilePath = getProfilePath(profileName);
  
  // Close existing browser daemon first
  await closeBrowser();
  
  // Wait a moment for clean shutdown
  await new Promise(r => setTimeout(r, 1000));
  
  return new Promise((resolve) => {
    const args = [
      "--profile", profilePath,
      ...(headed ? ["--headed"] : []),
      "open", url
    ];
    
    const proc = spawn("agent-browser", args, { shell: true });
    
    let output = "";
    let resolved = false;
    
    const resolveOnce = (result: { success: boolean; message: string }) => {
      if (!resolved) {
        resolved = true;
        resolve(result);
      }
    };
    
    const onSuccess = () => {
      if (resolved) return; // Don't mutate state after resolution
      setActiveProfile(profileName);
      // Touch the profile directory to update lastUsedAt
      try {
        const now = new Date();
        fs.utimesSync(profilePath, now, now);
      } catch {}
      resolveOnce({ success: true, message: `Browser opened with profile: ${profileName}` });
    };
    
    const checkOutput = (data: string) => {
      if (resolved) return; // Ignore after resolution
      output += data;
      // Look for success indicator in output (agent-browser prints ✓ on success)
      if (output.includes("✓") || output.includes("Browser opened") || output.includes("connected")) {
        onSuccess();
      }
    };
    
    proc.stdout?.on("data", (data) => { checkOutput(data.toString()); });
    proc.stderr?.on("data", (data) => { checkOutput(data.toString()); });
    
    proc.on("close", (code) => {
      if (resolved) return;
      if (code === 0) {
        onSuccess();
      } else {
        resolveOnce({ success: false, message: `Failed to open browser: ${output}` });
      }
    });
    
    proc.on("error", (err) => {
      if (resolved) return;
      resolveOnce({ success: false, message: `Error: ${err.message}` });
    });
    
    // Timeout: don't wait forever for daemon-mode processes
    setTimeout(() => {
      if (!resolved) {
        // If we got some output but no clear success/failure, assume success for headed mode
        if (headed && output.length > 0) {
          onSuccess();
        } else {
          resolveOnce({ success: false, message: `Timeout waiting for browser to open: ${output}` });
        }
      }
    }, 10000);
  });
}

/**
 * Save current browser session (cookies + localStorage) to profile backups
 */
export async function saveSession(profileName: string): Promise<{ success: boolean; message: string }> {
  const profilePath = getProfilePath(profileName);
  
  if (!fs.existsSync(profilePath)) {
    return { success: false, message: `Profile not found: ${profileName}` };
  }
  
  const cookiesFile = path.join(profilePath, "cookies-backup.json");
  const localStorageFile = path.join(profilePath, "localstorage-backup.json");
  
  try {
    // Export cookies
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("agent-browser", ["cookies", "get", "--json"], { shell: true });
      let output = "";
      proc.stdout?.on("data", (data) => { output += data.toString(); });
      proc.on("close", (code) => {
        if (code === 0 && output.trim()) {
          fs.writeFileSync(cookiesFile, output.trim());
          resolve();
        } else {
          reject(new Error("Failed to get cookies"));
        }
      });
      proc.on("error", reject);
    });
    
    // Export localStorage
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("agent-browser", ["storage", "local", "--json"], { shell: true });
      let output = "";
      proc.stdout?.on("data", (data) => { output += data.toString(); });
      proc.on("close", (code) => {
        if (code === 0 && output.trim()) {
          fs.writeFileSync(localStorageFile, output.trim());
        }
        resolve(); // localStorage may be empty, that's OK
      });
      proc.on("error", () => resolve());
    });
    
    return { success: true, message: `Session saved for profile: ${profileName}` };
  } catch (err: any) {
    return { success: false, message: `Failed to save session: ${err.message}` };
  }
}

/**
 * Delete a browser profile
 */
export function deleteProfile(profileName: string): { success: boolean; message: string } {
  const profilePath = getProfilePath(profileName);
  
  if (!fs.existsSync(profilePath)) {
    return { success: false, message: `Profile not found: ${profileName}` };
  }
  
  try {
    fs.rmSync(profilePath, { recursive: true, force: true });
    return { success: true, message: `Profile deleted: ${profileName}` };
  } catch (err: any) {
    return { success: false, message: `Failed to delete profile: ${err.message}` };
  }
}
