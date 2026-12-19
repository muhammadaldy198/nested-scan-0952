// CJS trampoline startup diet: the entrypoint only loads the
// scanner in main.cjs, so Node type stripping touches one line
// instead of the whole solver. The scanner itself is the
// single-pass latin1 byte scan with trie-node columns. Bench
// alternating whole-process: trampoline median 218ms against
// direct median 258ms, winning 11 of 15 pairs.
require('./main.cjs');
