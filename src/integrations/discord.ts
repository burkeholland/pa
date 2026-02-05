/**
 * Discord Integration
 * 
 * Enables the agent to send/receive DMs via Discord.
 * Requires a Discord bot token.
 */

import { Client, GatewayIntentBits, Partials, Message, TextChannel, DMChannel, PartialDMChannel } from "discord.js";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const PA_DIR = path.join(os.homedir(), ".pa");
const TOKEN_PATH = path.join(PA_DIR, "discord-token.txt");
const CONFIG_PATH = path.join(PA_DIR, "discord-config.json");

export interface DiscordConfig {
  userId: string;  // The user's Discord ID to DM
  channelId?: string;  // Cached DM channel ID
}

export interface DiscordMessage {
  id: string;
  content: string;
  author: string;
  authorId: string;
  timestamp: string;
  isBot: boolean;
}

class DiscordClient {
  private client: Client | null = null;
  private config: DiscordConfig | null = null;
  private token: string | null = null;
  private ready: boolean = false;
  private messageQueue: DiscordMessage[] = [];
  private onMessageCallback: ((msg: DiscordMessage) => void) | null = null;
  private cachedDMChannel: DMChannel | null = null;  // Cache the DM channel

  async initialize(): Promise<boolean> {
    try {
      if (!fs.existsSync(TOKEN_PATH)) {
        return false;
      }

      this.token = fs.readFileSync(TOKEN_PATH, "utf-8").trim();
      
      // Load config if exists
      if (fs.existsSync(CONFIG_PATH)) {
        this.config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
      }

      this.client = new Client({
        intents: [
          GatewayIntentBits.DirectMessages,
          GatewayIntentBits.MessageContent,
          GatewayIntentBits.Guilds,
        ],
        partials: [
          Partials.Channel,
          Partials.Message,
        ],
      });

      // Handle incoming messages
      this.client.on("messageCreate", (message: Message) => {
        if (message.author.bot) return;
        
        // Only accept DMs from the configured user
        if (this.config?.userId && message.author.id !== this.config.userId) {
          console.log(`🚫 Ignored DM from unauthorized user: ${message.author.username} (${message.author.id})`);
          return;
        }
        
        // Cache the DM channel for faster replies
        if (message.channel.type === 1) {
          this.cachedDMChannel = message.channel as DMChannel;
        }
        
        const msg: DiscordMessage = {
          id: message.id,
          content: message.content,
          author: message.author.username,
          authorId: message.author.id,
          timestamp: message.createdAt.toISOString(),
          isBot: message.author.bot,
        };

        // If no user configured yet, save from first DM (initial setup only)
        // This only happens ONCE during first-time setup when running interactively
        if (!this.config?.userId && message.channel.type === 1) {
          console.log(`📝 First-time setup: Saving your Discord user ID (${message.author.id})`);
          this.setUserId(message.author.id);
        }

        this.messageQueue.push(msg);
        
        if (this.onMessageCallback) {
          this.onMessageCallback(msg);
        }
      });

      this.client.on("clientReady", () => {
        this.ready = true;
        console.log(`Discord bot logged in as ${this.client?.user?.tag}`);
      });

      await this.client.login(this.token);
      
      // Wait for ready with timeout (prevents infinite hang)
      const LOGIN_TIMEOUT_MS = 15000;
      await Promise.race([
        new Promise<void>((resolve) => {
          if (this.ready) {
            resolve();
          } else {
            this.client!.once("clientReady", () => resolve());
          }
        }),
        new Promise<void>((_, reject) => {
          setTimeout(() => reject(new Error(`Discord login timeout after ${LOGIN_TIMEOUT_MS}ms`)), LOGIN_TIMEOUT_MS);
        }),
      ]);

      return true;
    } catch (error) {
      console.error("Discord initialization error:", error);
      return false;
    }
  }

  isConfigured(): boolean {
    return this.config !== null && !!this.config.userId;
  }

  isReady(): boolean {
    return this.ready;
  }

  getUserId(): string | null {
    return this.config?.userId || null;
  }

  setUserId(userId: string): void {
    this.config = { ...this.config, userId };
    if (!fs.existsSync(PA_DIR)) {
      fs.mkdirSync(PA_DIR, { recursive: true });
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(this.config, null, 2));
  }

  onMessage(callback: (msg: DiscordMessage) => void): void {
    this.onMessageCallback = callback;
  }

  /**
   * Get new messages since last check
   */
  getNewMessages(): DiscordMessage[] {
    const messages = [...this.messageQueue];
    this.messageQueue = [];
    return messages;
  }

  /**
   * Send a DM to the configured user
   */
  async sendDM(content: string): Promise<boolean> {
    if (!this.client || !this.config?.userId) {
      throw new Error("Discord not configured. Need user ID.");
    }

    try {
      // Use cached DM channel if available
      if (!this.cachedDMChannel) {
        const user = await this.client.users.fetch(this.config.userId);
        this.cachedDMChannel = await user.createDM();
      }
      await this.cachedDMChannel.send(content);
      return true;
    } catch (error) {
      // Clear cache on error (channel might be invalid)
      this.cachedDMChannel = null;
      console.error("Error sending DM:", error);
      throw error;
    }
  }

  /**
   * Get recent DM history with the user
   */
  async getDMHistory(limit: number = 25): Promise<DiscordMessage[]> {
    if (!this.client || !this.config?.userId) {
      throw new Error("Discord not configured. Need user ID.");
    }

    try {
      const user = await this.client.users.fetch(this.config.userId);
      const dmChannel = await user.createDM();
      const messages = await dmChannel.messages.fetch({ limit });

      return messages.map((m) => ({
        id: m.id,
        content: m.content,
        author: m.author.username,
        authorId: m.author.id,
        timestamp: m.createdAt.toISOString(),
        isBot: m.author.bot,
      })).reverse();
    } catch (error) {
      console.error("Error getting DM history:", error);
      throw error;
    }
  }

  async destroy(): Promise<void> {
    if (this.client) {
      this.client.destroy();
      this.client = null;
      this.ready = false;
    }
  }
}

// Singleton instance
let discordClient: DiscordClient | null = null;

export async function getDiscordClient(): Promise<DiscordClient> {
  if (!discordClient) {
    discordClient = new DiscordClient();
    await discordClient.initialize();
  }
  return discordClient;
}

export async function isDiscordConfigured(): Promise<boolean> {
  try {
    if (!fs.existsSync(TOKEN_PATH)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function isDiscordReady(): Promise<boolean> {
  try {
    const client = await getDiscordClient();
    return client.isReady() && client.isConfigured();
  } catch {
    return false;
  }
}
