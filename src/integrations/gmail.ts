/**
 * Gmail API Integration
 * 
 * Provides fast, reliable Gmail access via API instead of browser automation.
 * Requires OAuth2 credentials configured in ~/.pa/gmail-credentials.json
 */

// Bun compatibility: ensure global.fetch is available for gaxios
// @ts-ignore
if (typeof globalThis.fetch !== 'undefined' && typeof global !== 'undefined') {
  // @ts-ignore
  global.fetch = globalThis.fetch;
}

import { google, gmail_v1 } from "googleapis";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const PA_DIR = path.join(os.homedir(), ".pa");
const CREDENTIALS_PATH = path.join(PA_DIR, "gmail-credentials.json");
const TOKEN_PATH = path.join(PA_DIR, "gmail-token.json");

// OAuth2 scopes needed
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
];

export interface GmailMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  body: string;
  date: string;
  isUnread: boolean;
}

class GmailClient {
  private auth: any = null;
  private gmail: gmail_v1.Gmail | null = null;

  /**
   * Initialize Gmail client with OAuth2 authentication
   */
  async initialize(): Promise<boolean> {
    try {
      // Check if credentials exist
      if (!fs.existsSync(CREDENTIALS_PATH)) {
        return false;
      }

      const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, "utf-8"));
      const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;

      const oAuth2Client = new google.auth.OAuth2(
        client_id,
        client_secret,
        redirect_uris[0]
      );

      // Check if we have a token
      if (fs.existsSync(TOKEN_PATH)) {
        const token = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf-8"));
        oAuth2Client.setCredentials(token);
        
        // Auto-save refreshed tokens
        oAuth2Client.on("tokens", (newTokens) => {
          const current = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf-8"));
          const updated = { ...current, ...newTokens };
          fs.writeFileSync(TOKEN_PATH, JSON.stringify(updated), "utf-8");
        });
        
        this.auth = oAuth2Client;
        this.gmail = google.gmail({ version: "v1", auth: oAuth2Client });
        return true;
      }

      return false;
    } catch (error) {
      console.error("Gmail initialization error:", error);
      return false;
    }
  }

  /**
   * Get OAuth2 authorization URL
   */
  getAuthUrl(): string {
    if (!fs.existsSync(CREDENTIALS_PATH)) {
      throw new Error("Gmail credentials not found. Please set up OAuth2 credentials first.");
    }

    const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, "utf-8"));
    const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;

    const oAuth2Client = new google.auth.OAuth2(
      client_id,
      client_secret,
      redirect_uris[0]
    );

    return oAuth2Client.generateAuthUrl({
      access_type: "offline",
      scope: SCOPES,
    });
  }

  /**
   * Exchange authorization code for tokens
   */
  async getTokenFromCode(code: string): Promise<void> {
    const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, "utf-8"));
    const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;

    const oAuth2Client = new google.auth.OAuth2(
      client_id,
      client_secret,
      redirect_uris[0]
    );

    const { tokens } = await oAuth2Client.getToken(code);
    oAuth2Client.setCredentials(tokens);

    // Save token
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens), "utf-8");

    this.auth = oAuth2Client;
    this.gmail = google.gmail({ version: "v1", auth: oAuth2Client });
  }

  /**
   * List messages with optional query
   */
  async listMessages(query?: string, maxResults: number = 10): Promise<GmailMessage[]> {
    if (!this.gmail) {
      throw new Error("Gmail client not initialized");
    }

    const response = await this.gmail.users.messages.list({
      userId: "me",
      q: query,
      maxResults,
    });

    const messages = response.data.messages || [];
    const fullMessages: GmailMessage[] = [];

    for (const msg of messages) {
      if (msg.id) {
        const full = await this.getMessage(msg.id);
        if (full) {
          fullMessages.push(full);
        }
      }
    }

    return fullMessages;
  }

  /**
   * Get a single message by ID
   */
  async getMessage(messageId: string): Promise<GmailMessage | null> {
    if (!this.gmail) {
      throw new Error("Gmail client not initialized");
    }

    const response = await this.gmail.users.messages.get({
      userId: "me",
      id: messageId,
      format: "full",
    });

    const msg = response.data;
    const headers = msg.payload?.headers || [];

    const getHeader = (name: string): string => {
      const header = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase());
      return header?.value || "";
    };

    // Extract body
    let body = "";
    if (msg.payload?.parts) {
      const textPart = msg.payload.parts.find((p) => p.mimeType === "text/plain");
      if (textPart?.body?.data) {
        body = Buffer.from(textPart.body.data, "base64").toString("utf-8");
      }
    } else if (msg.payload?.body?.data) {
      body = Buffer.from(msg.payload.body.data, "base64").toString("utf-8");
    }

    return {
      id: msg.id || "",
      threadId: msg.threadId || "",
      from: getHeader("from"),
      to: getHeader("to"),
      subject: getHeader("subject"),
      snippet: msg.snippet || "",
      body,
      date: getHeader("date"),
      isUnread: msg.labelIds?.includes("UNREAD") || false,
    };
  }

  /**
   * Send an email
   */
  async sendMessage(to: string, subject: string, body: string, options?: { from?: string; cc?: string }): Promise<string> {
    if (!this.gmail) {
      throw new Error("Gmail client not initialized");
    }

    // Create RFC 2822 formatted message
    const email = [
      `To: ${to}`,
      options?.cc ? `Cc: ${options.cc}` : "",
      options?.from ? `From: ${options.from}` : "",
      `Subject: ${subject}`,
      "",
      body,
    ]
      .filter(Boolean)
      .join("\n");

    const encodedMessage = Buffer.from(email)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const response = await this.gmail.users.messages.send({
      userId: "me",
      requestBody: {
        raw: encodedMessage,
      },
    });

    return response.data.id || "";
  }

  /**
   * Reply to a message
   */
  async replyToMessage(
    messageId: string,
    body: string,
    options?: { replyAll?: boolean; cc?: string }
  ): Promise<string> {
    if (!this.gmail) {
      throw new Error("Gmail client not initialized");
    }

    // Get original message
    const original = await this.getMessage(messageId);
    if (!original) {
      throw new Error("Original message not found");
    }

    // Determine recipients
    const to = options?.replyAll ? original.to : original.from;
    const subject = original.subject.startsWith("Re:")
      ? original.subject
      : `Re: ${original.subject}`;

    // Create RFC 2822 formatted reply
    const email = [
      `To: ${to}`,
      options?.cc ? `Cc: ${options.cc}` : "",
      `Subject: ${subject}`,
      `In-Reply-To: ${messageId}`,
      `References: ${messageId}`,
      "",
      body,
    ].filter(Boolean).join("\n");

    const encodedMessage = Buffer.from(email)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const response = await this.gmail.users.messages.send({
      userId: "me",
      requestBody: {
        raw: encodedMessage,
        threadId: original.threadId,
      },
    });

    return response.data.id || "";
  }

  /**
   * Mark message as read
   */
  async markAsRead(messageId: string): Promise<void> {
    if (!this.gmail) {
      throw new Error("Gmail client not initialized");
    }

    await this.gmail.users.messages.modify({
      userId: "me",
      id: messageId,
      requestBody: {
        removeLabelIds: ["UNREAD"],
      },
    });
  }

  /**
   * Search messages
   */
  async search(query: string, maxResults: number = 20): Promise<GmailMessage[]> {
    return this.listMessages(query, maxResults);
  }

  /**
   * Get unread messages
   */
  async getUnreadMessages(maxResults: number = 20): Promise<GmailMessage[]> {
    return this.listMessages("is:unread", maxResults);
  }
}

// Singleton instance
let gmailClient: GmailClient | null = null;

export async function getGmailClient(): Promise<GmailClient> {
  if (!gmailClient) {
    gmailClient = new GmailClient();
    await gmailClient.initialize();
  }
  return gmailClient;
}

export async function isGmailConfigured(): Promise<boolean> {
  return fs.existsSync(CREDENTIALS_PATH) && fs.existsSync(TOKEN_PATH);
}
