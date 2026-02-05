/**
 * Human-like Memory System
 * 
 * Implements organic memory that works like human recall:
 * - AUTO-RECALL: Before responding, search for relevant memories
 * - AUTO-ENCODE: After responding, extract and store new facts
 * 
 * Uses LOCAL embeddings via Hugging Face Transformers.js - no API keys needed.
 * Model: all-MiniLM-L6-v2 (384 dimensions, ~23MB, downloads on first use)
 * 
 * Storage: Bun's native SQLite (bun:sqlite) with JSON embeddings and JS-side similarity.
 */

import { Database } from "bun:sqlite";
import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

const PA_DIR = path.join(os.homedir(), ".pa");
const MEMORY_DB_PATH = path.join(PA_DIR, "memory.db");

// Embedding pipeline singleton
let embedder: FeatureExtractionPipeline | null = null;
let embedderLoading: Promise<FeatureExtractionPipeline> | null = null;

async function getEmbedder(): Promise<FeatureExtractionPipeline> {
  if (embedder) return embedder;
  
  if (!embedderLoading) {
    embedderLoading = pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
      cache_dir: path.join(PA_DIR, "models"),
      dtype: "fp32", // Suppress dtype warning
    }).then(p => {
      embedder = p as FeatureExtractionPipeline;
      return embedder;
    });
  }
  
  return embedderLoading;
}

// Database singleton
let db: Database | null = null;

function getDb(): Database {
  if (!db) {
    fs.mkdirSync(PA_DIR, { recursive: true });
    db = new Database(MEMORY_DB_PATH);
    
    // Create table (embeddings stored as JSON text)
    db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        embedding TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        access_count INTEGER DEFAULT 0,
        last_accessed TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at);
    `);
  }
  return db;
}

/**
 * Generate embedding for text using local model
 */
async function embed(text: string): Promise<number[]> {
  const extractor = await getEmbedder();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  return Array.from(output.data as Float32Array);
}

/**
 * Calculate cosine similarity between two embeddings
 */
function cosineSimilarity(a: number[], b: number[]): number {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Store a memory with its embedding
 */
async function storeMemory(text: string): Promise<boolean> {
  const db = getDb();
  
  // Generate embedding
  const embedding = await embed(text);
  
  // Check for duplicates (>90% similarity)
  const existing = await recall(text, 1);
  if (existing.length > 0 && existing[0].similarity > 0.9) {
    return false;
  }
  
  // Insert with JSON embedding
  db.prepare(`
    INSERT INTO memories (text, embedding) VALUES (?, ?)
  `).run(text, JSON.stringify(embedding));
  
  return true;
}

export interface Memory {
  id: number;
  text: string;
  similarity: number;
  createdAt: string;
  accessCount: number;
}

/**
 * Recall relevant memories based on query
 * Uses JS-side cosine similarity (efficient for <10k memories)
 */
export async function recall(query: string, limit: number = 5): Promise<Memory[]> {
  const db = getDb();
  
  // Generate query embedding
  const queryEmbedding = await embed(query);
  
  // Fetch all memories (for small datasets, this is fine)
  const all = db.prepare(`
    SELECT id, text, embedding, created_at as createdAt, access_count as accessCount
    FROM memories
  `).all() as any[];
  
  // Compute similarity for each
  const scored = all.map(row => {
    const embedding = JSON.parse(row.embedding) as number[];
    const similarity = cosineSimilarity(queryEmbedding, embedding);
    return { ...row, similarity, embedding: undefined };
  });
  
  // Sort by similarity, take top N
  scored.sort((a, b) => b.similarity - a.similarity);
  const results = scored.slice(0, limit);
  
  // Update access counts for retrieved memories
  const now = new Date().toISOString();
  for (const r of results) {
    db.prepare(`
      UPDATE memories SET access_count = access_count + 1, last_accessed = ? WHERE id = ?
    `).run(now, r.id);
  }
  
  return results.map(r => ({
    id: r.id,
    text: r.text,
    similarity: r.similarity,
    createdAt: r.createdAt,
    accessCount: r.accessCount,
  }));
}

/**
 * Extract memorable facts from a conversation exchange
 * Uses simple heuristics instead of LLM to avoid external dependencies
 */
export async function extractAndStore(
  userMessage: string,
  assistantResponse: string
): Promise<string[]> {
  const stored: string[] = [];
  
  // Simple extraction patterns for user preferences and facts
  const patterns = [
    // "I prefer X", "I like X", "I love X"
    /\bi (?:prefer|like|love|enjoy|want|need|use|have|am|work)\b[^.!?]{5,80}/gi,
    // "My X is Y"
    /\bmy (?:name|job|email|phone|address|company|project|deadline|favorite)\b[^.!?]{3,60}/gi,
    // "I don't like/want X"
    /\bi (?:don'?t|do not|never|hate|dislike)\b[^.!?]{5,60}/gi,
    // "We decided/agreed X"
    /\bwe (?:decided|agreed|chose|picked|selected|will|should)\b[^.!?]{5,80}/gi,
    // "Remember that X", "Note that X"
    /\b(?:remember|note|keep in mind|don'?t forget)\b[^.!?]{5,80}/gi,
  ];
  
  // Extract from user message
  for (const pattern of patterns) {
    const matches = userMessage.match(pattern);
    if (matches) {
      for (const match of matches) {
        const cleaned = match.trim();
        if (cleaned.length > 10 && cleaned.length < 200) {
          const wasStored = await storeMemory(cleaned);
          if (wasStored) stored.push(cleaned);
        }
      }
    }
  }
  
  // Also store if user explicitly asks to remember something
  const rememberMatch = userMessage.match(/(?:remember|save|note|store)[:\s]+["']?([^"'\n.!?]+)/i);
  if (rememberMatch && rememberMatch[1]) {
    const fact = rememberMatch[1].trim();
    if (fact.length > 5 && fact.length < 200) {
      const wasStored = await storeMemory(fact);
      if (wasStored) stored.push(fact);
    }
  }
  
  return stored;
}

/**
 * Build memory context string for injection into system prompt
 */
export async function buildMemoryContext(query: string): Promise<string> {
  const memories = await recall(query, 5);
  
  if (memories.length === 0) {
    return "";
  }
  
  const memoryLines = memories
    .filter(m => m.similarity > 0.3)
    .map(m => `- ${m.text}`)
    .join("\n");
  
  if (!memoryLines) {
    return "";
  }
  
  return `\n<memories>\nRelevant things I remember:\n${memoryLines}\n</memories>\n`;
}

/**
 * Get memory statistics
 */
export function getMemoryStats(): { totalMemories: number; dbSizeBytes: number } {
  const db = getDb();
  const count = db.prepare("SELECT COUNT(*) as count FROM memories").get() as { count: number };
  
  let dbSize = 0;
  try {
    const stats = fs.statSync(MEMORY_DB_PATH);
    dbSize = stats.size;
  } catch {}
  
  return {
    totalMemories: count.count,
    dbSizeBytes: dbSize,
  };
}

/**
 * List recent memories
 */
export function listRecentMemories(limit: number = 10): Memory[] {
  const db = getDb();
  const results = db.prepare(`
    SELECT id, text, created_at as createdAt, access_count as accessCount
    FROM memories
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit) as any[];
  
  return results.map(r => ({
    id: r.id,
    text: r.text,
    similarity: 1,
    createdAt: r.createdAt,
    accessCount: r.accessCount,
  }));
}

/**
 * Delete a memory by ID
 */
export function deleteMemory(id: number): boolean {
  const db = getDb();
  const result = db.prepare("DELETE FROM memories WHERE id = ?").run(id);
  return result.changes > 0;
}

/**
 * Close database connection
 */
export function closeMemory(): void {
  if (db) {
    db.close();
    db = null;
  }
}

/**
 * Initialize memory system (pre-load embedding model)
 */
export async function initMemory(): Promise<void> {
  await getEmbedder();
  getDb();
}
