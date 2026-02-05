// Local embeddings with Transformers.js - no API keys needed
// Uses all-MiniLM-L6-v2 model (384-dimensional embeddings)

import { pipeline } from '@huggingface/transformers';

// Create embedding pipeline (downloads model on first run)
const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');

// Example texts to embed
const texts = [
  "The quick brown fox jumps over the lazy dog",
  "A fast auburn fox leaps above a sleepy canine",
  "Machine learning is transforming technology"
];

// Generate embeddings
console.log("Generating embeddings...\n");

for (const text of texts) {
  const output = await extractor(text, { pooling: 'mean', normalize: true });
  const embedding = Array.from(output.data);
  
  console.log(`Text: "${text.slice(0, 50)}..."`);
  console.log(`Embedding (first 5 dims): [${embedding.slice(0, 5).map(n => n.toFixed(4)).join(', ')}]`);
  console.log(`Dimensions: ${embedding.length}\n`);
}

// Cosine similarity helper
function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// Compare similarity between texts
console.log("--- Similarity Comparison ---");
const embeddings = await Promise.all(
  texts.map(t => extractor(t, { pooling: 'mean', normalize: true }))
);

const emb0 = Array.from(embeddings[0].data);
const emb1 = Array.from(embeddings[1].data);
const emb2 = Array.from(embeddings[2].data);

console.log(`"fox" sentence vs similar "fox" sentence: ${cosineSimilarity(emb0, emb1).toFixed(4)}`);
console.log(`"fox" sentence vs "ML" sentence: ${cosineSimilarity(emb0, emb2).toFixed(4)}`);
