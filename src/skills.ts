/**
 * Skills System
 * 
 * Manages the agent's learned skills - reusable procedures for common tasks.
 * Skills are created by the agent using the skill-creator skill when it
 * successfully completes a task after struggling.
 * 
 * Skills are stored as .md files in ~/.pa/skills/
 */

import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { recall } from "./memory.js";

const PA_DIR = path.join(os.homedir(), ".pa");
const SKILLS_DIR = path.join(PA_DIR, "skills");

// Ensure skills directory exists
function ensureSkillsDir(): void {
  if (!fs.existsSync(SKILLS_DIR)) {
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
  }
}

export interface SkillInfo {
  name: string;
  path: string;
  description: string;
  content: string;
}

/**
 * List all available skills
 */
export function listSkills(): SkillInfo[] {
  ensureSkillsDir();
  
  const skills: SkillInfo[] = [];
  
  try {
    const files = fs.readdirSync(SKILLS_DIR);
    
    for (const file of files) {
      if (file.endsWith(".md") || file.endsWith(".skill")) {
        const filePath = path.join(SKILLS_DIR, file);
        const content = fs.readFileSync(filePath, "utf-8");
        
        // Extract description from first paragraph or heading
        const lines = content.split("\n").filter(l => l.trim());
        let description = "";
        
        for (const line of lines) {
          if (line.startsWith("#")) {
            continue; // Skip headings
          }
          if (line.trim().length > 10) {
            description = line.trim().slice(0, 200);
            break;
          }
        }
        
        skills.push({
          name: file.replace(/\.(md|skill)$/, ""),
          path: filePath,
          description,
          content,
        });
      }
    }
  } catch (error) {
    // Skills dir might not exist yet
  }
  
  return skills;
}

/**
 * Search for relevant skills using semantic similarity
 */
export async function searchSkills(query: string): Promise<SkillInfo[]> {
  const skills = listSkills();
  
  if (skills.length === 0) {
    return [];
  }
  
  // Use memory's recall to find semantically similar skills
  // We search against skill descriptions
  const matches: { skill: SkillInfo; similarity: number }[] = [];
  
  for (const skill of skills) {
    // Create a searchable string from skill content
    const searchText = `${skill.name} ${skill.description} ${skill.content.slice(0, 500)}`;
    
    // Use embedding similarity via memory system
    const memories = await recall(searchText, 1);
    
    // Simple keyword matching as fallback
    const queryLower = query.toLowerCase();
    const contentLower = searchText.toLowerCase();
    
    let score = 0;
    const queryWords = queryLower.split(/\s+/);
    for (const word of queryWords) {
      if (word.length > 3 && contentLower.includes(word)) {
        score += 0.2;
      }
    }
    
    if (score > 0.1) {
      matches.push({ skill, similarity: Math.min(score, 1) });
    }
  }
  
  // Sort by similarity
  matches.sort((a, b) => b.similarity - a.similarity);
  
  return matches.slice(0, 5).map(m => m.skill);
}

/**
 * Get a skill by name
 */
export function getSkill(name: string): SkillInfo | null {
  ensureSkillsDir();
  
  // Try different extensions
  const extensions = [".md", ".skill", ""];
  
  for (const ext of extensions) {
    const filePath = path.join(SKILLS_DIR, name + ext);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf-8");
      const lines = content.split("\n").filter(l => l.trim());
      let description = "";
      
      for (const line of lines) {
        if (!line.startsWith("#") && line.trim().length > 10) {
          description = line.trim().slice(0, 200);
          break;
        }
      }
      
      return {
        name: name.replace(/\.(md|skill)$/, ""),
        path: filePath,
        description,
        content,
      };
    }
  }
  
  return null;
}

/**
 * Save a new skill
 */
export function saveSkill(name: string, content: string): string {
  ensureSkillsDir();
  
  const safeName = name.replace(/[^a-zA-Z0-9-_]/g, "-").toLowerCase();
  const filePath = path.join(SKILLS_DIR, `${safeName}.md`);
  
  fs.writeFileSync(filePath, content, "utf-8");
  
  return filePath;
}

/**
 * Get the skills directory path
 */
export function getSkillsDir(): string {
  ensureSkillsDir();
  return SKILLS_DIR;
}

/**
 * Build context about available skills for the system prompt
 */
export function buildSkillsContext(): string {
  const skills = listSkills();
  
  if (skills.length === 0) {
    return "";
  }
  
  const skillList = skills
    .map(s => `- **${s.name}**: ${s.description || "(no description)"}`)
    .join("\n");
  
  return `\n## Available Skills\nYou have learned these skills from past experiences:\n${skillList}\n\nUse skill_get to load a skill's full instructions when relevant.\n`;
}
