#!/usr/bin/env node
/* Which UI tests does shard K of N run? Prints one Playwright filter (file:line:column) per
 * line, for the test step to pass on the command line.
 *
 *   node test/ci-shard.js 2 5            the filters for shard 2 of 5
 *   node test/ci-shard.js 2 5 --check    the same, after asking Playwright to list them and
 *                                        failing unless it lists exactly the tests dealt
 *
 * Why not `playwright test --shard=K/N`? It cuts the list into N consecutive slices of equal
 * length, and the slow tests are not spread through the list: drawers.spec.js is 118 tests
 * and 43% of the suite's time, in one stretch. On the first run of five shards one took 12.5
 * minutes of tests and another 4.9. Dealing the tests out one at a time, like cards, gives
 * every shard a share of every file, so the five finish much closer together (it does not
 * weigh the tests by how long they take, so they are close, not equal).
 *
 * Tests written in a loop share one line, so the unit dealt is a place in a file, and all the
 * tests declared there go together. Every unit goes to exactly one shard, and the deal
 * depends only on the list, so the shards cannot disagree about it.
 */
'use strict';
const { execFileSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/* Playwright's own listing, flattened to [{ place, tests }] in the order it lists them. */
const listing = (extra = []) => {
  const json = JSON.parse(execFileSync('npx', ['playwright', 'test', '--list', '--reporter=json', ...extra], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'],
  }));
  if (json.errors && json.errors.length) throw new Error(`Playwright could not list the tests: ${json.errors[0].message}`);
  const rel = path.relative(ROOT, json.config.rootDir).split(path.sep).join('/');
  const units = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs || []) {
      const place = `${rel}/${spec.file}:${spec.line}:${spec.column}`;
      // the workflow hands these to the shell unquoted, and Playwright reads them as patterns
      if (/[^\w./:@-]/.test(place)) throw new Error(`${JSON.stringify(place)} has a character that cannot be passed on the command line safely`);
      units.set(place, (units.get(place) || 0) + spec.tests.length);
    }
    for (const s of suite.suites || []) walk(s);
  };
  for (const s of json.suites) walk(s);
  return [...units].map(([place, tests]) => ({ place, tests }));
};

/* Shard `k` of `n` (1-based): every n-th unit, starting from the k-th. */
const deal = (units, k, n) => {
  if (!Number.isInteger(k) || !Number.isInteger(n) || n < 1 || k < 1 || k > n) throw new Error(`shard ${k} of ${n} makes no sense`);
  return units.filter((_, i) => i % n === k - 1);
};

/* What shard k runs, or an error if that would be nothing. `playwright test --shard` exits 0
   when it finds no tests at all, so a suite that stopped being found (a moved folder, a
   changed pattern) would pass in all five shards and turn the required check green. */
const plan = (units, k, n) => {
  if (!units.length) throw new Error('Playwright lists no tests at all');
  const mine = deal(units, k, n);
  if (!mine.length) throw new Error(`shard ${k} of ${n} got no tests, and a shard that runs nothing would pass`);
  return mine;
};

module.exports = { deal, plan, listing };

if (require.main === module) {
  const [k, n] = process.argv.slice(2, 4).map(Number);
  try {
    const all = listing();
    const mine = plan(all, k, n);
    const dealt = mine.reduce((a, u) => a + u.tests, 0);
    if (process.argv.includes('--check')) {
      const asked = listing(mine.map((u) => u.place)).reduce((a, u) => a + u.tests, 0);
      if (asked !== dealt) throw new Error(`dealt ${dealt} tests but Playwright lists ${asked} for those filters`);
    }
    console.error(`shard ${k} of ${n}: ${dealt} of ${all.reduce((a, u) => a + u.tests, 0)} tests, in ${mine.length} places`);
    console.log(mine.map((u) => u.place).join('\n'));
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
