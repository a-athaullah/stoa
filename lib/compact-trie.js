'use strict';
// Smaller stand-in for the Unigram tokenizer's CharTrie (transformers.js). The library builds one
// node object + one Map per vocab prefix: ~505k nodes and ~135 MB of worker heap for the e5 vocab.
// This answers the same common_prefix_search from the vocab Map the model already keeps
// (tokens_to_ids) plus one Set of every prefix, which only exists to stop the scan where the
// original trie would run out of children (~80 MB less, ~0.15 ms more per message).
//
// The output must be the original's exactly, in the same order: the tokenizer builds its lattice
// from it, so any difference changes token ids and therefore every stored vector.

function isOneCodePoint(ch) {
  if (typeof ch !== 'string' || !ch.length || ch.length > 2) return false;
  return ch.length === 1 || ch.codePointAt(0) > 0xffff;
}

function createPrefixSearch(vocab) {
  const prefixes = new Set();
  for (const token of vocab.keys()) {
    let p = '';
    for (const ch of token) { p += ch; prefixes.add(p); }
  }
  return {
    // Same contract as CharTrie.common_prefix_search: chars is an array of code points
    // (Array.from(sentence)); yields every vocab token that starts at `start`, shortest first.
    *common_prefix_search(chars, start = 0) {
      let prefix = '';
      for (let i = start; i < chars.length; ++i) {
        const ch = chars[i];
        // CharTrie children are keyed by single code points, so any other element ends its walk.
        if (!isOneCodePoint(ch)) return;
        prefix += ch;
        if (!prefixes.has(prefix)) return;
        if (vocab.has(prefix)) yield prefix;
      }
    },
  };
}

// Replaces model.trie in place when the model has the shape this was written against
// (transformers.js Unigram: trie.common_prefix_search + tokens_to_ids Map). Anything else keeps
// the library's trie: returns false and changes nothing.
function compactUnigramTrie(model) {
  if (typeof model?.trie?.common_prefix_search !== 'function' || !(model.tokens_to_ids instanceof Map)) return false;
  model.trie = createPrefixSearch(model.tokens_to_ids);
  return true;
}

module.exports = { compactUnigramTrie, createPrefixSearch };
