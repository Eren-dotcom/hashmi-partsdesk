#!/usr/bin/env node
// ── Fetch + verify the int8 all-MiniLM-L6-v2 ONNX model ──────────────────────
// The 23 MB model binary is NOT in the source tree. This script downloads it
// from a PINNED Hugging Face commit, verifies byte size AND SHA-256, and only
// then writes assets/embeddings/model.onnx. Any mismatch aborts without
// touching the existing file — a corrupt/partial model must never reach a
// release build.
//
// Usage:  node tools/fetch-minilm-model.cjs [--out path]
// Requires: Node 18+ (global fetch). No npm packages.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PIN = {
  commit: '1110a243fdf4706b3f48f1d95db1a4f5529b4d41',
  base: 'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/1110a243fdf4706b3f48f1d95db1a4f5529b4d41',
  licence: 'Apache-2.0',
  files: [
    { remote: 'onnx/model_qint8_arm64.onnx', local: 'model.onnx', bytes: 23026053, sha256: '4278337fd0ff3c68bfb6291042cad8ab363e1d9fbc43dcb499fe91c871902474', fnv1a: 'f68f426b' },
    { remote: 'vocab.txt', local: 'vocab.txt', bytes: 231508, sha256: '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3', fnv1a: '51f53068' },
    { remote: 'config.json', local: 'config.json', bytes: 612, sha256: '953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41' },
    { remote: 'tokenizer_config.json', local: 'tokenizer_config.json', bytes: 350, sha256: 'acb92769e8195aabd29b7b2137a9e6d6e25c476a4f15aa4355c233426c61576b' },
  ],
};

function fnv1a(buf) {
  let h = 0x811c9dc5;
  for (const b of buf) { h = Math.imul(h ^ b, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

async function main() {
  const outIdx = process.argv.indexOf('--out');
  const outDir = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : path.join(__dirname, '..', 'assets', 'embeddings');
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`Licence: ${PIN.licence} · commit ${PIN.commit}`);
  for (const f of PIN.files) {
    const url = `${PIN.base}/${f.remote}`;
    process.stdout.write(`→ ${f.remote} … `);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) { console.error(`\nHTTP ${res.status} for ${url}`); process.exit(1); }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length !== f.bytes) { console.error(`\nSIZE MISMATCH: got ${buf.length} B, pinned ${f.bytes} B — nothing written.`); process.exit(1); }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== f.sha256) { console.error(`\nSHA-256 MISMATCH: got ${sha}, pinned ${f.sha256} — nothing written.`); process.exit(1); }
    const fnv = fnv1a(buf);
    if (f.fnv1a && fnv !== f.fnv1a) { console.error(`\nFNV-1a MISMATCH: got ${fnv}, expected ${f.fnv1a} — nothing written.`); process.exit(1); }
    const dest = path.join(outDir, f.local);
    fs.writeFileSync(dest, buf);
    console.log(`ok (${f.bytes.toLocaleString()} B, sha256 ${sha.slice(0, 12)}…, fnv1a ${fnv})`);
  }
  console.log('\nDone. Next: tools/generate-vectors.py against your real catalogue.db, then build the dev client.');
}

main().catch((e) => { console.error(e); process.exit(1); });
