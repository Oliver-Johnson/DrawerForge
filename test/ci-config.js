#!/usr/bin/env node
/* Is the CI workflow still the one that was reviewed?
 *
 * Every way this breaks is quiet, and each one is a rule somebody chose on purpose:
 *   - an action named by tag (`@v5`) runs whatever code that tag points at today, and a
 *     tag can be moved; a commit cannot. Pinned, the code that ran last month is the code
 *     that runs now, until a reviewed pull request changes it.
 *   - a token that can write, and a checkout that leaves it in .git/config for every later
 *     step (npm packages included) to read, is more access than a test run has any use for.
 *   - no job timeout means a hung test holds a runner for six hours.
 *   - the ruleset on main requires the checks `check` and `ui`. Renaming either one, letting
 *     it be skipped, or hollowing out what it does turns "green" into a guess.
 *   - a push to main must never be cancelled: the indexnow job diffs that push alone.
 *   - the UI suite is split into shards; one dropped from the list is a fifth of the suite
 *     silently not running, and a shard that finds no tests passes.
 *   - anything that lets a failing job or step still count as a pass.
 *   - `npm test` and the workflow list the same checks by hand, and drift apart quietly.
 *
 * There is no YAML library here (the quick CI job installs nothing), so the workflow is read
 * line by line. It is written in the plain block style this expects, and anything this
 * cannot read, or does not know the meaning of, is reported rather than skipped. After
 * checking the real files the checks are run again on copies of the workflow with one rule
 * broken each, which must all be caught: a check that passes everything would look exactly
 * the same as one that works.
 *
 *   node test/ci-config.js                  every workflow and .github/dependabot.yml
 *   node test/ci-config.js some/build.yml   one file, treated as build.yml (to see what a
 *                                           different version of it would be told)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const shard = require('./ci-shard.js');

const ROOT = path.join(__dirname, '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const DEPENDABOT = path.join(ROOT, '.github', 'dependabot.yml');
const BUILD = 'build.yml';

/* the jobs the ruleset on main requires; each must stay a small aggregate under this name */
const REQUIRED = ['check', 'ui'];
/* jobs allowed to sit outside both aggregates: indexnow runs after them, and the report
   job only exists to explain a failed shard */
const UNGATED = ['indexnow', 'ui-report'];
/* what an aggregate does, to the letter: it passes only if every job it waits for says
   `success`, and only if there was at least one */
const AGGREGATE_ENV = "${{ join(needs.*.result, ' ') }}";
const AGGREGATE_RUN = [
  'echo "jobs waited for: $RESULTS"',
  '[ -n "$RESULTS" ] || exit 1',
  'for r in $RESULTS; do [ "$r" = success ] || exit 1; done',
].join('\n');

/* The keys this reader knows the meaning of. Anything else on a job or a step could change
   what a pass means (continue-on-error, a job-level permissions or concurrency, a matrix
   exclude, a step that never runs), so it is reported until someone decides it is fine. */
const JOB_KEYS = ['name', 'runs-on', 'timeout-minutes', 'needs', 'if', 'env', 'strategy', 'steps'];
const STEP_KEYS = ['name', 'id', 'uses', 'with', 'run', 'env'];
const STRATEGY_KEYS = ['fail-fast', 'matrix'];
const MATRIX_KEYS = ['shard'];
/* The top level and the environment variables this knows the meaning of. A top-level
   `defaults: run: shell:` can turn every run step into a no-op that exits 0, and an env
   such as `CI: ''` or `NODE_OPTIONS` changes how the tests behave, so each is reported
   until someone decides it is fine. */
const TOP_KEYS = ['name', 'on', 'permissions', 'concurrency', 'jobs'];
const JOB_ENV = ['RESULTS', 'PLAYWRIGHT_HTML_OPEN'];
const STEP_ENV = ['PLAYWRIGHT_BLOB_OUTPUT_NAME', 'BEFORE', 'AFTER'];
/* the one command that runs a shard's tests, to the letter: nothing after it can swallow
   a failure (`|| true`) or stop it running anything (`--list`, `--pass-with-no-tests`) */
const SHARD_TEST_RUN = 'npx playwright test $(cat shard-filters.txt) --reporter=list,blob';

/* ---- reading the workflow ---- */

/* The indented lines under a top-level `key:`, up to the next top-level line. */
const block = (lines, key) => {
  const at = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
  if (at < 0) return null;
  const out = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return { head: lines[at], body: out };
};

const stripComment = (v) => v.replace(/\s+#.*$/, '').trim();

/* the `key:` lines of a block at one indent, in order */
const keysAt = (lines, indent) => lines.map((l) => new RegExp(`^ {${indent}}([A-Za-z][\\w-]*):`).exec(l)).filter(Boolean).map((m) => m[1]);

/* `key: value` pairs one level under `name:` (an env or with block) in a run of lines */
const mapUnder = (lines, name, indent) => {
  const at = lines.findIndex((l) => new RegExp(`^ {${indent}}${name}:\\s*$`).test(l));
  const out = {};
  if (at < 0) return out;
  for (let i = at + 1; i < lines.length && new RegExp(`^ {${indent + 2}}\\S`).test(lines[i]); i++) {
    const m = new RegExp(`^ {${indent + 2}}([\\w-]+):[ \\t]*(.*)$`).exec(lines[i]);
    if (m) out[m[1]] = stripComment(m[2]);
  }
  return out;
};

const parseStep = (lines) => {
  const text = lines.join('\n');
  // the first key shares the line with the dash; the rest sit eight spaces in
  const step = { uses: null, pin: null, comment: null, run: null, keys: [], withKeys: mapUnder(lines, 'with', 8), env: mapUnder(lines, 'env', 8) };
  step.keys = [/^ {6}- ([A-Za-z][\w-]*):/.exec(lines[0]), ...lines.slice(1).map((l) => /^ {8}([A-Za-z][\w-]*):/.exec(l))].filter(Boolean).map((m) => m[1]);
  const u = /^(?: {6}- | {8})uses:[ \t]*(\S+)(?:[ \t]+#[ \t]*(\S+))?/m.exec(text);
  if (u) {
    step.uses = u[1];
    step.comment = u[2] || null;
    const at = u[1].indexOf('@');
    step.pin = at < 0 ? '' : u[1].slice(at + 1);
  }
  const r = /^(?: {6}- | {8})run:[ \t]*(.*)$/m.exec(text);
  if (r) {
    if (/^[|>][+-]?$/.test(r[1].trim())) {
      const i = lines.findIndex((l) => /^(?: {6}- | {8})run:/.test(l));
      step.run = lines.slice(i + 1).filter((l) => /^ {10}/.test(l)).map((l) => l.slice(10)).join('\n');
    } else {
      step.run = stripComment(r[1]);
    }
  }
  return step;
};

const parseJob = (name, lines) => {
  const text = lines.join('\n');
  const job = { name, timeout: null, needs: [], if: null, shards: null, steps: [], keys: keysAt(lines, 4), env: mapUnder(lines, 'env', 4), strategyKeys: [], matrixKeys: [] };
  const t = /^ {4}timeout-minutes:[ \t]*(\d+)[ \t]*$/m.exec(text);
  if (t) job.timeout = Number(t[1]);
  const n = /^ {4}needs:[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (n) job.needs = n[1].replace(/^\[|\]$/g, '').split(',').map((s) => stripComment(s)).filter(Boolean);
  const i = /^ {4}if:[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (i) job.if = i[1];
  const sAt = lines.findIndex((l) => /^ {4}strategy:\s*$/.test(l));
  if (sAt >= 0) {
    const strat = [];
    for (let k = sAt + 1; k < lines.length && /^ {5}|^\s*$/.test(lines[k]); k++) strat.push(lines[k]);
    job.strategyKeys = keysAt(strat, 6);
    const mAt = strat.findIndex((l) => /^ {6}matrix:\s*$/.test(l));
    if (mAt >= 0) job.matrixKeys = keysAt(strat.slice(mAt + 1), 8);
  }
  const s = /^ {8}shard:[ \t]*\[([^\]]*)\]/m.exec(text);
  if (s) job.shards = s[1].split(',').map((x) => Number(x.trim()));
  const at = lines.findIndex((l) => /^ {4}steps:\s*$/.test(l));
  if (at >= 0) {
    let cur = null;
    for (const l of lines.slice(at + 1)) {
      if (/^ {6}- /.test(l)) { cur = [l]; job.steps.push(cur); } else if (cur) cur.push(l);
    }
    job.steps = job.steps.map(parseStep);
  }
  return job;
};

const parseWorkflow = (raw) => {
  const lines = raw.replace(/\r/g, '').split('\n');
  const jobsBlock = block(lines, 'jobs');
  const jobs = {};
  const unreadable = [];
  if (jobsBlock) {
    let cur = null;
    for (const l of jobsBlock.body) {
      const h = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
      if (h) {
        cur = { name: h[1], lines: [] };
        if (jobs[h[1]]) unreadable.push(`job ${h[1]} appears twice`);
        jobs[h[1]] = cur;
      } else if (/^ {2}\S/.test(l) && !/^ {2}#/.test(l)) {
        // a line at job level that is not a plain `name:`, such as `name: # note`, which
        // GitHub reads as a job and this would fold into the one above
        unreadable.push(`cannot read the job header ${JSON.stringify(l.trim())}: write each as a bare \`name:\` line`);
      } else if (cur) cur.lines.push(l);
    }
    for (const k of Object.keys(jobs)) jobs[k] = parseJob(k, jobs[k].lines);
  }
  const topKeys = lines.map((l) => /^([A-Za-z][\w-]*):/.exec(l)).filter(Boolean).map((m) => m[1]);
  // The blocks that decide what runs and with what (env, with, strategy, matrix, defaults, steps)
  // are only read in the plainest form: a bare `key:` line, then indented `name: value` lines.
  // Anything else is valid YAML that this reader would not see into (a map on one line, a
  // comment after the key, `- env:` as a step's first key, a quoted key, a map on the next
  // line), so it is reported, not skipped.
  const inline = [];
  lines.forEach((l, i) => {
    const m = /^(\s*)(-\s+)?(["']?)(env|with|strategy|matrix|defaults|steps)\3:[ \t]*(.*)$/.exec(l);
    if (!m) return;
    const odd = m[2] || m[3] || m[5];
    if (odd) { inline.push(l.trim()); return; }
    if (!/^(env|with)$/.test(m[4])) return;
    for (let k = i + 1; k < lines.length; k++) {
      const next = lines[k];
      if (!next.trim() || /^\s*#/.test(next)) continue;
      if (next.length - next.trimStart().length <= m[1].length) break;
      if (!/^\s+[A-Za-z_][\w-]*:/.test(next)) inline.push(`${m[4]}: … ${next.trim()}`);
    }
  });
  return { permissions: block(lines, 'permissions'), concurrency: block(lines, 'concurrency'), jobs, unreadable, topKeys, inline };
};

/* ---- the rules ---- */

const everyStep = (wf) => Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => ({ job: j.name, step: s })));
const dupes = (list) => list.filter((k, i) => list.indexOf(k) !== i);

/* rules for every workflow file */
const GENERAL = {
  'the workflow was readable': (wf) => {
    const out = [...wf.unreadable];
    for (const k of wf.topKeys.filter((x) => !TOP_KEYS.includes(x))) out.push(`top-level \`${k}:\` is not understood (\`defaults\` can turn every run step into a no-op, \`env\` changes how the tests behave)`);
    for (const k of dupes(wf.topKeys)) out.push(`top-level \`${k}:\` is given twice`);
    for (const l of wf.inline) out.push(`${JSON.stringify(l)}: this check only reads these blocks as a bare \`key:\` line followed by indented \`name: value\` lines`);
    if (!Object.keys(wf.jobs).length) out.push('no jobs found: this check reads plain block-style YAML');
    for (const j of Object.values(wf.jobs)) {
      if (!j.steps.length) out.push(`${j.name}: no steps found: this check reads plain block-style YAML`);
      for (const k of dupes(j.keys)) out.push(`${j.name}: \`${k}:\` is given twice`);
      for (const k of j.keys.filter((x) => !JOB_KEYS.includes(x))) out.push(`${j.name}: \`${k}:\` is not a job key this check understands`);
      for (const k of Object.keys(j.env).filter((x) => !JOB_ENV.includes(x))) out.push(`${j.name}: env ${k} is not one this check understands`);
      for (const k of j.strategyKeys.filter((x) => !STRATEGY_KEYS.includes(x))) out.push(`${j.name}: strategy \`${k}:\` is not understood`);
      for (const k of j.matrixKeys.filter((x) => !MATRIX_KEYS.includes(x))) out.push(`${j.name}: matrix \`${k}:\` is not understood (an exclude or include changes which shards run)`);
      j.steps.forEach((s, i) => {
        for (const k of dupes(s.keys)) out.push(`${j.name}: step ${i + 1} has \`${k}:\` twice`);
        for (const k of Object.keys(s.env).filter((x) => !STEP_ENV.includes(x))) out.push(`${j.name}: step ${i + 1} sets env ${k}, which this check does not understand`);
        for (const k of s.keys.filter((x) => !STEP_KEYS.includes(x))) {
          // a step condition is only understood on the artifact uploads, which run on failure on purpose
          if (k === 'if' && /^actions\/upload-artifact@/.test(s.uses || '')) continue;
          out.push(`${j.name}: step ${i + 1} has \`${k}:\`, which this check does not understand (it can stop a step counting or running)`);
        }
      });
    }
    return out;
  },
  'the token can only read': (wf) => {
    const p = wf.permissions;
    if (!p) return ['no top-level `permissions:` block, so the token gets the repository default'];
    if (p.body.every((l) => !l.trim())) {
      return /^permissions:[ \t]*(read-all|\{\s*\})/.test(p.head) ? [] : ['`permissions:` is not a read-only block'];
    }
    return p.body.map((l) => /^ {2}([\w-]+):[ \t]*(\S+)/.exec(l)).filter(Boolean)
      .filter((m) => !['read', 'none'].includes(m[2])).map((m) => `top-level permission ${m[1]}: ${m[2]} is not read-only`);
  },
  'every action is pinned to a commit': (wf) => everyStep(wf).filter((x) => x.step.uses && !x.step.uses.startsWith('./'))
    .flatMap(({ job, step }) => {
      const out = [];
      if (!/^[0-9a-f]{40}$/.test(step.pin)) out.push(`${job}: ${step.uses} is not pinned to a full commit (40 hex digits)`);
      else if (!/^v\d+\.\d+\.\d+/.test(step.comment || '')) out.push(`${job}: ${step.uses} has no \`# vX.Y.Z\` comment, which is what Dependabot reads to keep it current`);
      return out;
    }),
  'no checkout leaves its credentials behind': (wf) => everyStep(wf)
    .filter((x) => /^actions\/checkout@/.test(x.step.uses || '') && x.step.withKeys['persist-credentials'] !== 'false')
    .map((x) => `${x.job}: checkout without \`persist-credentials: false\``),
  'every job has a timeout': (wf) => Object.values(wf.jobs).filter((j) => !(j.timeout > 0)).map((j) => `${j.name}: no timeout-minutes`),
};

/* rules for build.yml only */
const BUILD_RULES = {
  'the jobs the ruleset requires exist, and cannot be skipped into a pass': (wf) => REQUIRED.flatMap((n) => {
    const j = wf.jobs[n];
    if (!j) return [`no job named \`${n}\`: the ruleset on main requires a check by that name`];
    const out = [];
    if (!/^\$\{\{\s*always\(\)\s*\}\}$/.test(j.if || '')) out.push(`${n}: must have \`if: \${{ always() }}\`, or a failed job before it leaves it skipped, and a skipped check counts as passed`);
    if (j.env.RESULTS !== AGGREGATE_ENV) out.push(`${n}: env RESULTS must be exactly \`${AGGREGATE_ENV}\``);
    if (j.steps.length !== 1 || j.steps[0].run !== AGGREGATE_RUN) out.push(`${n}: must have the one step that fails unless every job it waits for succeeded, exactly:\n${AGGREGATE_RUN.replace(/^/gm, '    ')}`);
    return out;
  }),
  'every job is waited for by check or ui': (wf) => {
    const waited = new Set(REQUIRED.flatMap((n) => (wf.jobs[n] ? wf.jobs[n].needs : [])));
    return Object.keys(wf.jobs).filter((n) => !REQUIRED.includes(n) && !UNGATED.includes(n) && !waited.has(n))
      .map((n) => `${n}: not waited for by check or ui, so it could fail with both of them green`);
  },
  'indexnow announces nothing until check and ui have passed': (wf) => {
    const j = wf.jobs.indexnow;
    if (!j) return ['no indexnow job'];
    return REQUIRED.filter((n) => !j.needs.includes(n)).map((n) => `indexnow does not need ${n}`);
  },
  'a push to main is never cancelled': (wf) => {
    const c = wf.concurrency;
    if (!c) return ['no concurrency block (superseded pull request runs keep burning minutes)'];
    const body = c.body.join('\n');
    const out = [];
    if (!/^ {2}group:.*github\.run_id/m.test(body)) out.push('concurrency group must fall back to github.run_id, so each push to main has a group of its own');
    if (!/^ {2}cancel-in-progress:[ \t]*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}[ \t]*$/m.test(body)) out.push("cancel-in-progress must be exactly `${{ github.event_name == 'pull_request' }}`");
    return out;
  },
  'the shards add up to the whole suite, and none can run nothing': (wf) => Object.values(wf.jobs).filter((j) => j.shards || j.matrixKeys.includes('shard')).flatMap((j) => {
    if (!j.shards) return [`${j.name}: the matrix \`shard:\` list is not in the [1, 2, 3] form this check reads, so it cannot tell which shards run`];
    const n = j.shards.length;
    const out = [];
    if (j.shards.some((v, i) => v !== i + 1)) out.push(`${j.name}: shard list ${JSON.stringify(j.shards)} is not 1..${n}`);
    const runs = j.steps.map((s, i) => ({ i, run: s.run || '', env: s.env }));
    const pick = runs.filter((r) => /ci-shard\.js/.test(r.run));
    const test = runs.filter((r) => /playwright test\b/.test(r.run));
    if (runs.some((r) => /--shard\b/.test(r.run))) out.push(`${j.name}: Playwright's own --shard on top of the dealt tests would run only the tests both pick`);
    if (pick.length !== 1) out.push(`${j.name}: needs exactly one step that runs test/ci-shard.js`);
    for (const r of pick) {
      const m = /^node test\/ci-shard\.js \$\{\{\s*matrix\.shard\s*\}\} (\d+) --check > shard-filters\.txt$/.exec(r.run);
      if (!m) out.push(`${j.name}: the pick step must be \`node test/ci-shard.js \${{ matrix.shard }} ${n} --check > shard-filters.txt\` (--check makes it verify what it dealt)`);
      else if (Number(m[1]) !== n) out.push(`${j.name}: deals into ${m[1]} shards but the matrix has ${n}`);
    }
    if (test.length !== 1) out.push(`${j.name}: needs exactly one step that runs \`playwright test\``);
    for (const r of test) {
      if (r.run !== SHARD_TEST_RUN) out.push(`${j.name}: the test step must be exactly \`${SHARD_TEST_RUN}\` (without the filters it runs the whole suite in every shard; anything added can swallow a failure or stop it running tests)`);
      if (pick.length === 1 && pick[0].i !== r.i - 1) out.push(`${j.name}: the test step must come straight after the step that picks the tests, so nothing can change the filters in between`);
      if (!/^report-\$\{\{\s*matrix\.shard\s*\}\}\.zip$/.test(r.env.PLAYWRIGHT_BLOB_OUTPUT_NAME || '')) out.push(`${j.name}: PLAYWRIGHT_BLOB_OUTPUT_NAME must be report-\${{ matrix.shard }}.zip, or the shards' reports overwrite one another`);
    }
    return out;
  }),
};

/* npm test and the workflow each list the checks by hand */
const driftRule = (wf, pkg) => {
  const split = (s) => s.split('&&').map((c) => c.trim()).filter(Boolean);
  const fastList = split(pkg.scripts['test:fast'] || '');
  const testList = split(pkg.scripts.test || '');
  const out = [];
  if (testList[0] !== 'npm run test:fast') out.push('`npm test` must start with `npm run test:fast`');
  const rest = testList.slice(1);
  const cmds = (n) => (wf.jobs[n] ? wf.jobs[n].steps.map((s) => s.run).filter((r) => r && /^node /.test(r)) : []);
  const inFast = cmds('fast');
  if (JSON.stringify(inFast) !== JSON.stringify(fastList)) {
    const miss = fastList.filter((c) => !inFast.includes(c));
    const extra = inFast.filter((c) => !fastList.includes(c));
    out.push(`the fast job and \`npm run test:fast\` differ${miss.length ? `; workflow lacks: ${miss.join(', ')}` : ''}${extra.length ? `; workflow has extra: ${extra.join(', ')}` : ''}${!miss.length && !extra.length ? ' in order' : ''}`);
  }
  const audits = ['bin-audit', 'plate-audit'].flatMap(cmds);
  if (JSON.stringify([...audits].sort()) !== JSON.stringify([...rest].sort())) {
    out.push(`the audit jobs run [${audits.join(', ')}] but \`npm test\` adds [${rest.join(', ')}] after the fast checks`);
  }
  return out;
};

const dependabotRule = (text) => {
  if (text == null) return ['.github/dependabot.yml is missing'];
  const out = [];
  const blocks = text.split(/^ {2}- /m).slice(1);
  for (const eco of ['github-actions', 'npm']) {
    const b = blocks.find((x) => new RegExp(`^package-ecosystem:[ \\t]*${eco}\\b`, 'm').test(x));
    if (!b) out.push(`dependabot does not watch ${eco}`);
    else if (!/^[ \t]+interval:[ \t]*monthly\b/m.test(b)) out.push(`dependabot checks ${eco} on a schedule other than monthly`);
  }
  return out;
};

/* what test/ci-shard.js promises, on made-up lists (it needs Playwright for the real one) */
const dealRule = () => {
  const out = [];
  const units = Array.from({ length: 23 }, (_, i) => ({ place: `f${i}`, tests: 1 + (i % 3) }));
  for (const n of [1, 5, 8]) {
    const seen = [];
    for (let k = 1; k <= n; k++) seen.push(...shard.plan(units, k, n).map((u) => u.place));
    if (seen.length !== units.length || new Set(seen).size !== units.length) out.push(`dealing 23 places into ${n} shards loses or repeats one`);
    const sizes = Array.from({ length: n }, (_, k) => shard.plan(units, k + 1, n).length);
    if (Math.max(...sizes) - Math.min(...sizes) > 1) out.push(`dealing 23 places into ${n} shards is uneven: ${sizes}`);
  }
  for (const [what, args] of [['no tests at all', [[], 1, 5]], ['more shards than places', [units.slice(0, 3), 4, 5]], ['a shard number out of range', [units, 6, 5]]]) {
    try { shard.plan(...args); out.push(`ci-shard.js accepts ${what}, and a shard that runs nothing passes`); } catch (e) { /* refused, as it must be */ }
  }
  return out;
};

/* Everything wrong with one build.yml, as sentences. */
const problems = (raw, { pkg, dependabot, build = true } = {}) => {
  const wf = parseWorkflow(raw);
  const rules = { ...GENERAL, ...(build ? BUILD_RULES : {}) };
  const out = [];
  for (const [what, fn] of Object.entries(rules)) for (const p of fn(wf)) out.push(`${what}: ${p}`);
  if (build && pkg) for (const p of driftRule(wf, pkg)) out.push(`npm test and the workflow agree: ${p}`);
  if (build && dependabot !== undefined) for (const p of dependabotRule(dependabot)) out.push(`dependabot is set up: ${p}`);
  return out;
};

/* ---- run ---- */

let bad = 0;
const line = (what, ok, detail) => {
  console.log(`  ${what.padEnd(72)}${ok ? 'ok' : `WRONG — ${detail}`}`);
  if (!ok) bad++;
};

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const dependabot = fs.existsSync(DEPENDABOT) ? fs.readFileSync(DEPENDABOT, 'utf8') : null;
const arg = process.argv[2];
const files = arg ? [path.resolve(arg)] : fs.readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join(WORKFLOWS, f));

let buildText = null;
let clean = true;
for (const f of files) {
  const isBuild = !!arg || path.basename(f) === BUILD;
  const text = fs.readFileSync(f, 'utf8');
  if (isBuild) buildText = text;
  console.log(`${path.relative(ROOT, f)}${isBuild ? ' (the build)' : ''}`);
  const wf = parseWorkflow(text);
  const rules = { ...GENERAL, ...(isBuild ? BUILD_RULES : {}) };
  for (const [what, fn] of Object.entries(rules)) {
    const p = fn(wf);
    line(what, !p.length, p.join('; '));
    if (p.length) clean = false;
  }
  if (isBuild) {
    const d = driftRule(wf, pkg);
    line('npm test and the workflow list the same checks', !d.length, d.join('; '));
    const dp = dependabotRule(dependabot);
    line('dependabot watches the actions and npm, monthly', !dp.length, dp.join('; '));
    if (d.length || dp.length) clean = false;
  }
}
if (!buildText) { console.log(`no ${BUILD} found in ${WORKFLOWS}`); process.exit(1); }
const dl = dealRule();
line('test/ci-shard.js deals every test once and refuses to run nothing', !dl.length, dl.join('; '));

/* The same checks, each against a copy with one rule broken. Every one has to be caught,
   or a clean result above says nothing. */
if (clean && !dl.length) {
  console.log('\nthe checks catch what they are for');
  const swap = (from, to) => (t) => {
    if (!t.includes(from)) throw new Error(`self-test is out of date: ${JSON.stringify(from)} is no longer in the workflow`);
    return t.replace(from, to);
  };
  const SAMPLE_PIN = /actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+/;
  const BROKEN = [
    ['an action named by tag', (t) => { if (!SAMPLE_PIN.test(t)) throw new Error('self-test is out of date: no pinned checkout'); return t.replace(SAMPLE_PIN, 'actions/checkout@v5'); }, /pinned/],
    ['a pinned action with no version comment', (t) => t.replace(/(actions\/checkout@[0-9a-f]{40}) # v\d+\.\d+\.\d+/, '$1'), /comment/],
    ['no permissions block', swap('permissions:\n  contents: read\n', ''), /permissions/],
    ['a token that can write', swap('permissions:\n  contents: read\n', 'permissions:\n  contents: write\n'), /not read-only/],
    ['a checkout that keeps credentials', swap('        with:\n          persist-credentials: false\n', ''), /persist-credentials/],
    ['a job with no timeout', swap('    timeout-minutes: 10\n', ''), /no timeout/],
    ['the check aggregate that can be skipped', swap('  check:\n    if: ${{ always() }}\n', '  check:\n'), /always/],
    ['a check aggregate that never looks at the results', swap('          for r in $RESULTS; do [ "$r" = success ] || exit 1; done\n', ''), /fails unless every job/],
    ['a check aggregate that ignores a failure', swap('[ "$r" = success ] || exit 1; done', '[ "$r" = success ] || true; done'), /fails unless every job/],
    ['an aggregate that passes with nothing to wait for', swap('          [ -n "$RESULTS" ] || exit 1\n', ''), /fails unless every job/],
    ['an aggregate reading the wrong results', swap("RESULTS: ${{ join(needs.*.result, ' ') }}", "RESULTS: ${{ join(needs.fast.result, ' ') }}"), /env RESULTS/],
    ['no job named ui', swap('\n  ui:\n', '\n  ui-done:\n'), /no job named `ui`/],
    ['a job nobody waits for', (t) => `${t.trimEnd()}\n\n  extra:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: echo hi\n`, /not waited for/],
    ['a job header with a comment on it, folded into the job above', swap('  plate-audit:\n', '  plate-audit: # slow\n'), /job header/],
    ['indexnow that no longer waits for ui', swap('    needs: [check, ui]\n', '    needs: [check]\n'), /indexnow does not need ui/],
    ['a push to main that can be cancelled', swap("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", 'cancel-in-progress: true'), /cancel-in-progress/],
    ['a group shared by every push to main', swap(' || github.run_id }}', ' || github.ref }}'), /run_id/],
    ['a shard count that disagrees with the matrix', swap('ci-shard.js ${{ matrix.shard }} 5 --check', 'ci-shard.js ${{ matrix.shard }} 4 --check'), /matrix has 5/],
    ['a shard missing from the matrix', swap('shard: [1, 2, 3, 4, 5]', 'shard: [1, 2, 3, 4]'), /shard/],
    ['a shard that is not verified after it is dealt', swap(' --check > shard-filters.txt', ' > shard-filters.txt'), /--check/],
    ['a test step that ignores the dealt tests', swap('npx playwright test $(cat shard-filters.txt) ', 'npx playwright test '), /whole suite/],
    ['a test step that swallows a failure', swap('--reporter=list,blob\n        env', '--reporter=list,blob || true\n        env'), /exactly/],
    ['a test step that only lists the tests', swap('--reporter=list,blob\n        env', '--reporter=list,blob --list\n        env'), /exactly/],
    ['a test step that passes with no tests', swap('--reporter=list,blob\n        env', '--reporter=list,blob --grep=@nothing --pass-with-no-tests\n        env'), /exactly/],
    ['a step that rewrites the filters between the pick and the test', swap('      # the pages are static and load over file://, so there is no server to start\n      - run: npx playwright test $(cat', '      - run: echo test/ui/a11y.spec.js:73:3 > shard-filters.txt\n      # the pages are static and load over file://, so there is no server to start\n      - run: npx playwright test $(cat'), /straight after/],
    ['a matrix written as a block list', swap('        shard: [1, 2, 3, 4, 5]\n', '        shard:\n          - 1\n          - 2\n'), /not in the \[1, 2, 3\] form/],
    ['a default shell that runs nothing', swap('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n\ndefaults:\n  run:\n    shell: true {0}\n'), /top-level `defaults:`/],
    ['a top-level env that changes how the tests behave', swap('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n\nenv:\n  CI: \'\'\n'), /top-level `env:`/],
    ['an env written on one line, out of the reader\'s sight', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    env: { NODE_OPTIONS: --require ./x.js }\n'), /only reads these blocks/],
    ['an env with a comment after the key', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    env: # note\n      NODE_OPTIONS: --require ./x.js\n'), /only reads these blocks/],
    ['an env as a step\'s first key', swap('      - run: node test/fit-check.js\n', '      - env: { NODE_OPTIONS: --require ./x.js }\n        run: node test/fit-check.js\n'), /only reads these blocks/],
    ['an env map on the line after the key', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    env:\n      { NODE_OPTIONS: --require ./x.js }\n'), /only reads these blocks/],
    ['an env with a quoted key', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    "env":\n      NODE_OPTIONS: --require ./x.js\n'), /only reads these blocks/],
    ['a with written on one line', swap('        with:\n          persist-credentials: false\n', '        with: { persist-credentials: false, ref: main }\n'), /only reads these blocks/],
    ['a job env that changes how a job runs', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    env:\n      NODE_OPTIONS: --require ./x.js\n'), /env NODE_OPTIONS/],
    ["Playwright's own --shard on top of the dealt tests", swap('npx playwright test $(cat shard-filters.txt) ', 'npx playwright test $(cat shard-filters.txt) --shard=1/5 '), /--shard/],
    ['shard reports that overwrite one another', swap('PLAYWRIGHT_BLOB_OUTPUT_NAME: report-${{ matrix.shard }}.zip', 'PLAYWRIGHT_BLOB_OUTPUT_NAME: report.zip'), /overwrite/],
    ['a matrix exclude', swap('        shard: [1, 2, 3, 4, 5]\n', '        shard: [1, 2, 3, 4, 5]\n        exclude:\n          - shard: 3\n'), /exclude/],
    ['continue-on-error on a job', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n'), /continue-on-error/],
    ['continue-on-error on a step', swap('      - run: node test/fit-check.js\n', '      - run: node test/fit-check.js\n        continue-on-error: true\n'), /continue-on-error/],
    ['a test step that never runs', swap('      - run: npx playwright test $(cat shard-filters.txt) --reporter=list,blob\n', '      - run: npx playwright test $(cat shard-filters.txt) --reporter=list,blob\n        if: false\n'), /`if:`/],
    ['write permissions on one job', swap('  bin-audit:\n    runs-on: ubuntu-latest\n', '  bin-audit:\n    runs-on: ubuntu-latest\n    permissions: write-all\n'), /permissions/],
    ['a check dropped from the fast job', swap('      - run: node test/app-check.js\n', ''), /differ/],
    ['an audit dropped from its job', swap('      - run: node test/plate-audit.js\n', '      - run: echo skipped\n'), /audit jobs/],
  ];
  for (const [what, mutate, want] of BROKEN) {
    let found;
    try { found = problems(mutate(buildText), { pkg, dependabot }); } catch (e) { line(what, false, e.message); continue; }
    const hit = found.some((p) => want.test(p));
    line(what, hit, hit ? '' : `not caught (reported: ${found.length ? found.join(' | ') : 'nothing'})`);
  }
  const dep = (label, mutate, want) => {
    const found = dependabotRule(mutate(dependabot || ''));
    const hit = found.some((p) => want.test(p));
    line(label, hit, hit ? '' : `not caught (reported: ${found.join(' | ') || 'nothing'})`);
  };
  dep('dependabot on a weekly schedule', (t) => t.replace(/monthly/g, 'weekly'), /other than monthly/);
  dep('dependabot not watching npm', (t) => t.replace('package-ecosystem: npm', 'package-ecosystem: pip'), /does not watch npm/);
  dep('no dependabot file', () => null, /missing/);
  const drift = JSON.parse(JSON.stringify(pkg));
  drift.scripts['test:fast'] += ' && node test/not-in-the-workflow.js';
  const found = problems(buildText, { pkg: drift, dependabot });
  line('a check added to npm test and not to the workflow', found.some((p) => /lacks: node test\/not-in-the-workflow/.test(p)), `not caught (reported: ${found.join(' | ') || 'nothing'})`);
} else {
  console.log('\n(the checks that catch a broken copy are skipped until the real files are clean)');
}

console.log(bad ? `\n${bad} WRONG` : '\nthe workflow is as reviewed');
process.exit(bad ? 1 : 0);
