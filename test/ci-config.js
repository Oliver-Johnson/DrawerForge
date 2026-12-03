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
 *   - the ruleset on main requires the checks `check` and `ui`. Renaming either one, or
 *     letting either pass when a job it waits for was skipped, turns "green" into a guess.
 *   - a push to main must never be cancelled: the indexnow job diffs that push alone.
 *   - the UI suite is split into shards; one dropped from the list is a fifth of the suite
 *     silently not running.
 *   - `npm test` and the workflow list the same checks by hand, and drift apart quietly.
 *
 * There is no YAML library here (the quick CI job installs nothing), so the workflow is read
 * line by line. It is written in the plain block style this expects, and anything this
 * cannot read is reported rather than skipped. After checking the real files the checks are
 * run again on copies of the workflow with one rule broken each, which must all be
 * caught: a check that passes everything would look exactly the same as one that works.
 *
 *   node test/ci-config.js                  every workflow and .github/dependabot.yml
 *   node test/ci-config.js some/build.yml   one file, treated as build.yml (to see what a
 *                                           different version of it would be told)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const DEPENDABOT = path.join(ROOT, '.github', 'dependabot.yml');
const BUILD = 'build.yml';

/* the jobs the ruleset on main requires; each must stay a small aggregate under this name */
const REQUIRED = ['check', 'ui'];
/* jobs allowed to sit outside both aggregates: indexnow runs after them, and the report
   job only exists to explain a failed shard */
const UNGATED = ['indexnow', 'ui-report'];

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

const parseStep = (lines) => {
  const text = lines.join('\n');
  const step = { uses: null, pin: null, comment: null, run: null, withKeys: {} };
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
  const w = lines.findIndex((l) => /^ {8}with:\s*$/.test(l));
  if (w >= 0) {
    for (let i = w + 1; i < lines.length && /^ {10}\S/.test(lines[i]); i++) {
      const m = /^ {10}([\w-]+):[ \t]*(.*)$/.exec(lines[i]);
      if (m) step.withKeys[m[1]] = stripComment(m[2]);
    }
  }
  return step;
};

const parseJob = (name, lines) => {
  const text = lines.join('\n');
  const job = { name, timeout: null, needs: [], if: null, shards: null, steps: [] };
  const t = /^ {4}timeout-minutes:[ \t]*(\d+)[ \t]*$/m.exec(text);
  if (t) job.timeout = Number(t[1]);
  const n = /^ {4}needs:[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (n) job.needs = n[1].replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  const i = /^ {4}if:[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (i) job.if = i[1];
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
  if (jobsBlock) {
    let cur = null;
    for (const l of jobsBlock.body) {
      const h = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
      if (h) { cur = { name: h[1], lines: [] }; jobs[h[1]] = cur; } else if (cur) cur.lines.push(l);
    }
    for (const k of Object.keys(jobs)) jobs[k] = parseJob(k, jobs[k].lines);
  }
  return { permissions: block(lines, 'permissions'), concurrency: block(lines, 'concurrency'), jobs };
};

/* ---- the rules ---- */

const everyStep = (wf) => Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => ({ job: j.name, step: s })));

/* rules for every workflow file */
const GENERAL = {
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
  'the workflow was readable': (wf) => !Object.keys(wf.jobs).length ? ['no jobs found: this check reads plain block-style YAML'] :
    Object.values(wf.jobs).filter((j) => !j.steps.length).map((j) => `${j.name}: no steps found: this check reads plain block-style YAML`),
};

/* rules for build.yml only */
const BUILD_RULES = {
  'the jobs the ruleset requires exist, and cannot be skipped into a pass': (wf) => REQUIRED.flatMap((n) => {
    const j = wf.jobs[n];
    if (!j) return [`no job named \`${n}\`: the ruleset on main requires a check by that name`];
    return /^\$\{\{\s*always\(\)\s*\}\}$/.test(j.if || '') ? [] :
      [`${n}: must have \`if: \${{ always() }}\`, or a failed job before it leaves it skipped, and a skipped check counts as passed`];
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
  'the shards add up to the whole suite': (wf) => Object.values(wf.jobs).filter((j) => j.shards).flatMap((j) => {
    const n = j.shards.length;
    const out = [];
    if (j.shards.some((v, i) => v !== i + 1)) out.push(`${j.name}: shard list ${JSON.stringify(j.shards)} is not 1..${n}`);
    const runs = j.steps.filter((s) => /--shard=/.test(s.run || ''));
    if (!runs.length) out.push(`${j.name}: no step passes --shard`);
    for (const s of runs) {
      const m = /--shard=\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/.exec(s.run);
      if (!m) out.push(`${j.name}: --shard is not of the form \${{ matrix.shard }}/${n}`);
      else if (Number(m[1]) !== n) out.push(`${j.name}: runs --shard=…/${m[1]} but the matrix has ${n} shards`);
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

/* The same checks, each against a copy with one rule broken. Every one has to be caught,
   or a clean result above says nothing. */
if (clean) {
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
    ['no job named ui', swap('\n  ui:\n', '\n  ui-done:\n'), /no job named `ui`/],
    ['a job nobody waits for', (t) => `${t.trimEnd()}\n\n  extra:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: echo hi\n`, /not waited for/],
    ['indexnow that no longer waits for ui', swap('    needs: [check, ui]\n', '    needs: [check]\n'), /indexnow does not need ui/],
    ['a push to main that can be cancelled', swap("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", 'cancel-in-progress: true'), /cancel-in-progress/],
    ['a group shared by every push to main', swap(' || github.run_id }}', ' || github.ref }}'), /run_id/],
    ['a shard count that disagrees with the matrix', swap('/5 --reporter', '/4 --reporter'), /matrix has 5/],
    ['a shard missing from the matrix', swap('shard: [1, 2, 3, 4, 5]', 'shard: [1, 2, 3, 4]'), /shard/],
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
