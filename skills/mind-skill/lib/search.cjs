'use strict';

const { fileVersion, safeFile } = require('./io.cjs');

function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().trim();
}

function terms(value) {
  const original = String(value ?? '');
  const expanded = original.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  // Preserve C++, C# and dotted names as searchable identifiers as well as their parts.
  const identifiers = original === expanded ? original : original + ' ' + expanded;
  const tokens = normalize(identifiers).match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*(?:\+\+|#)?/gu) || [];
  const unique = new Set(tokens);
  for (const token of tokens) {
    for (const part of token.split(/[._-]/)) unique.add(part);
  }
  return unique;
}

function buildIndex(facts) {
  const postings = new Map();
  const documents = facts.map(({ id, category, title, detail, sources }, index) => {
    function add(value, weight) {
      for (const term of terms(value)) {
        let matches = postings.get(term);
        if (!matches) postings.set(term, matches = new Map());
        matches.set(index, Math.max(weight, matches.get(index) || 0));
      }
    }
    add(detail, 1);
    for (const source of sources || []) add(source.path, 2);
    add(title, 4);
    add(id, 5);
    return { id, category, title };
  });
  return { documents, postings };
}

// Each process holds at most one project's index. Atomic replacements by another
// process invalidate it, even when the new project has the same revision number.
let cached;
function searchFacts(root, query, limit, loadProject) {
  const phrase = normalize(query);
  if (!phrase) return [];
  if (phrase.length > 1024) throw Error('Search query exceeds 1024 characters');
  const queryTerms = terms(query);
  if (queryTerms.size > 64) throw Error('Use up to 64 distinct search terms');
  if (!queryTerms.size) return [];
  const file = safeFile(root, '.mind/project.json');
  const signature = fileVersion(file);
  if (!cached || cached.file !== file || cached.signature !== signature) {
    cached = { file, signature, ...buildIndex(loadProject().facts) };
  }
  const { documents, postings } = cached;
  const scores = new Map();
  for (const term of queryTerms) {
    let candidates = postings.get(term);
    if (!candidates) {
      if (term.length < 3) continue;
      candidates = new Map();
      for (const [token, rows] of postings) {
        if (!token.includes(term)) continue;
        for (const [index, weight] of rows) candidates.set(index, Math.max(candidates.get(index) || 0, weight / 2));
      }
    }
    const rarity = Math.log1p((documents.length + 1) / (candidates.size + 1));
    for (const [index, weight] of candidates) scores.set(index, (scores.get(index) || 0) + rarity * weight);
  }
  return [...scores].map(([index, score]) => {
    const doc = documents[index];
    const exact = normalize(doc.id) === phrase ? 2 : Number(normalize(doc.title) === phrase);
    return { doc, exact, score };
  }).sort((a, b) => b.exact - a.exact || b.score - a.score || a.doc.id.localeCompare(b.doc.id, 'en'))
    .slice(0, Math.max(1, Math.min(20, limit)))
    .map(({ doc, score }) => ({ ...doc, score: Number(score.toFixed(3)) }));
}
module.exports = { searchFacts };
