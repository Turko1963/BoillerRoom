// Release new rule versions: records the hash of every id@version not yet in server/engine/rules-frozen.json.
// A released hash is never changed or removed here: a changed rule needs a new version (the app refuses to load otherwise).
//   npm run rules:release
import { readFileSync, writeFileSync } from 'node:fs';
process.env.RULES_RELEASE = '1';
const { DEFINITIONS, hashOf } = await import('../server/engine/setups.js');
const file = new URL('../server/engine/rules-frozen.json', import.meta.url), frozen = JSON.parse(readFileSync(file, 'utf8'));
let added = 0;
for (const d of DEFINITIONS) {
  const key = `${d.id}@${d.version}`, hash = hashOf(d);
  if (!frozen[key]) { frozen[key] = hash; added++; console.log(`released ${key} ${hash}`); }
  else if (frozen[key] !== hash) console.log(`CHANGED ${key}: released ${frozen[key]}, now ${hash}. Not touched: give the rule a new version.`);
}
writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(frozen).sort()), null, 2) + '\n');
console.log(`${added} new version(s) released.`);
