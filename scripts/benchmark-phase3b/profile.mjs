// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Measures the parts of a job for scripts/benchmark-phase3b-jobs.mjs --profile. It wraps named functions of the
// packaged files with a clock; the project itself contains no measuring code. A part contains the parts it calls.
const OPERATIONS = 'src/background/library-operations.js', ADAPTER = 'src/background/indexeddb-library.js';
const CLOCK = `globalThis.jobParts ??= new Map(); const partTime = (name, from) => { const row = globalThis.jobParts.get(name) ?? [0, 0]; row[0]++; row[1] += performance.now() - from; globalThis.jobParts.set(name, row); }, timedPart = (name, work) => { const from = performance.now(); let value; try { value = work(); } catch (error) { partTime(name, from); throw error; } return value?.then ? value.finally(() => partTime(name, from)) : (partTime(name, from), value); };\n`;
const FUNCTIONS = {
  [OPERATIONS]: { load: 'read records', wholeDifferences: 'compare whole library', titleDifferences: 'compare titles', otherDifferences: 'compare other records', planScan: 'plan scan', scanScope: 'choose records', writePlan: 'save plan', groupChange: 'group: merge with current titles', finishScan: 'finish scan', save: 'save result' },
  [ADAPTER]: { related: 'prepare: find related titles', prepare: 'prepare change', changedEntries: 'search blocks: calculate', saveEntries: 'search blocks: write', forgetSetAside: 'clean set-aside records', saveResult: 'adapter: save', commit: 'adapter: commit', followChange: 'search blocks: memory', buildBlocks: 'index: one step' },
};
const PIECES = {
  [OPERATIONS]: [['await writer.execute(operation, args, null, options)', 'rules of the operation'], ["await forgetAccount(args[0], 'after')", 'clean retained copies']],
  [ADAPTER]: [['valid = validateDatabase(mini);', 'prepare: validate', 'valid = '], ['onCommitted({ revision, changed }', 'notify pages', '', null]],
};
export function addProfile(files) {
  for (const [path, names] of Object.entries(FUNCTIONS)) {
    let text = files.get(path).toString('utf8');
    for (const [name, label] of Object.entries(names)) {
      const found = [...text.matchAll(new RegExp(`(async )?function ${name}\\(`, 'gu'))]; if (found.length !== 1) throw Error(`${name}: ${found.length} definitions in ${path}`);
      text = text.replace(found[0][0], `${found[0][1] ?? ''}function ${name}(...all) { return timedPart('${label}', () => ${name}Itself(...all)); }\n${found[0][1] ?? ''}function ${name}Itself(`);
    }
    for (const [piece, label, prefix = '', close] of PIECES[path]) { if (close === null) continue; if (text.split(piece).length !== 2) throw Error(`${piece} is not unique in ${path}`); const inner = piece.slice(prefix.length).replace(/^await /u, '').replace(/;$/u, ''); text = text.replace(piece, `${prefix}${piece.startsWith('await') ? 'await ' : ''}timedPart('${label}', () => ${inner})${piece.endsWith(';') ? ';' : ''}`); }
    if (path === ADAPTER) {
      // The writing transaction: until the last request is made, and until the browser reports it saved.
      const start = "...(stages ? ['work'] : [])])], 'readwrite', async tx => {", end = 'tx.objectStore(\'meta\').put({ ...now, totals, sequence: state.sequence, revision: state.revision });\n    });';
      if (text.split(start).length !== 2 || text.split(end).length !== 2) throw Error('The writing transaction was not found.');
      text = text.replace(start, `${start} const partFrom = performance.now();`).replace(end, "tx.objectStore('meta').put({ ...now, totals, sequence: state.sequence, revision: state.revision }); partTime('transaction: requests', partFrom); partDone = performance.now();\n    }); partTime('transaction: write and complete', partDone);").replace('for (const [store, row] of plan.writes.values()) tx.objectStore(store).put(row);', "const partWait = async (name, work) => { const from = performance.now(); work(); await answer(tx.objectStore('meta').get('library')); partTime(`transaction: ${name}`, from); }; await partWait('delete records', () => {}); for (const kind of new Set([...plan.writes.values()].map(([store]) => store))) await partWait(`write ${kind}`, () => { for (const [store, row] of plan.writes.values()) if (store === kind) tx.objectStore(store).put(row); });").replace('const prepared = libraryChanged ? await changedEntries(plan)', 'let partDone; const prepared = libraryChanged ? await changedEntries(plan)');
    }
    if (path === ADAPTER) for (const [piece, next] of [
      ["const items = await answer(tx.objectStore('items').getAll(state?.after ? Range.lowerBound(state.after, true) : null, BLOCK_SIZE * STEP_BLOCKS)); return { state, sequence, items, rows: await withDetails(tx, items.filter(item => readable('items', item))) };", "const items = await timedPart('index: read titles', () => answer(tx.objectStore('items').getAll(state?.after ? Range.lowerBound(state.after, true) : null, BLOCK_SIZE * STEP_BLOCKS))); return { state, sequence, items, rows: await timedPart('index: read notes', () => withDetails(tx, items.filter(item => readable('items', item)))) };"],
      ["blocks.push(...BLOCK_PARTS.map(part => packBlock(part, start, allEntries(part, group, known))));", "timedPart('index: calculate', () => blocks.push(...BLOCK_PARTS.map(part => packBlock(part, start, allEntries(part, group, known)))));"],
      ["    return run(['meta', BLOCKS], 'readwrite', async tx => {\n      const meta = tx.objectStore('meta'), now", "    const stepFrom = performance.now(); let stepOpen, stepPut; return run(['meta', BLOCKS], 'readwrite', async tx => {\n      const meta = tx.objectStore('meta'), now"],
      ["      for (const block of blocks) tx.objectStore(BLOCKS).put(block);\n", "      stepOpen = performance.now(); partTime('index: open transaction', stepFrom); for (const block of blocks) { await timedPart(`index: put ${block.part}`, () => answer(tx.objectStore(BLOCKS).put(block))); globalThis.blockBytes = (globalThis.blockBytes ?? 0) + block.data.length; } stepPut = performance.now();\n"],
      ["return { done: last, built: items.length };\n    }, 'relaxed');", "return { done: last, built: items.length };\n    }, 'relaxed').finally(() => partTime('index: complete transaction', stepPut));"],
    ]) { if (text.split(piece).length !== 2) throw Error('A step of the index was not found.'); text = text.replace(piece, () => next); }
    const at = text.lastIndexOf('\nimport ') < 0 ? 0 : text.indexOf('\n', text.indexOf(';', text.lastIndexOf('\nimport '))) + 1; files.set(path, Buffer.from(text.slice(0, at) + CLOCK + text.slice(at)));
  }
}
