#!/usr/bin/env node
// proof-gate — a task is done when this exits 0, not when the AI says "done".
//
//   proof-gate lock <task>                    pin the acceptance files (a human runs this, then commits)
//   proof-gate <task>                         run checks + controls, write a receipt, print 4 lines
//   proof-gate <task> --rules-from <git-ref>  same, but take proof-gate.json and the pins from <git-ref>
//
// Exit codes: 0 = green, 1 = red, 2 = refused (setup is incomplete, nothing was judged).
// MIT License. No dependencies. Node 18+.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';

const CONFIG = 'proof-gate.json';
const DIR = '.proof-gate';
const LOCKS = posix.join(DIR, 'locks.json');
const TAIL_LINES = 20;

function print(task, code, detail, receipt, note) {
  console.log(`TASK: ${task ?? '-'}`);
  console.log(`GATE: ${code} (${detail})`);
  console.log(`RECEIPT: ${receipt ?? '-'}`);
  console.log(`NOTE: ${note || '-'}`);
  process.exit(code);
}

function refuse(task, why) {
  print(task, 2, 'refused', null, why);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readJson(path) {
  return existsSync(path) ? parseJson(readFileSync(path, 'utf8')) : null;
}

function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// The version of a file as committed at <ref>, path relative to the current directory.
function readJsonAt(ref, path) {
  const text = git(['show', `${ref}:./${path}`]);
  return text === null ? null : parseJson(text);
}

// Line endings are normalised, so a Windows checkout does not "change" a locked file.
function hashFile(path) {
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(text).digest('hex');
}

function run(step) {
  const started = Date.now();
  const r = spawnSync(step.run, {
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, ...(step.env || {}) },
    timeout: (step.timeoutSeconds ?? 600) * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const full = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.status === null && r.signal);
  return {
    name: step.name ?? step.run,
    run: step.run,
    exit: timedOut ? null : r.status,
    timedOut: Boolean(timedOut),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    tail: full.split('\n').slice(-TAIL_LINES).join('\n'),
    full,
  };
}

// A control must fail. If it says how it must fail, a crash or any other failure does not count.
function controlProblem(spec, c) {
  if (c.timedOut) return `control timed out: ${c.name}`;
  if (c.exit === 0) return `control passed, so the check cannot say no: ${c.name}`;
  if (spec.expectExit !== undefined && c.exit !== spec.expectExit) {
    return `control failed for the wrong reason (exit ${c.exit}, expected ${spec.expectExit}): ${c.name}`;
  }
  if (spec.expectOutput !== undefined && !new RegExp(spec.expectOutput).test(c.full)) {
    return `control failed for the wrong reason (output has no match for "${spec.expectOutput}"): ${c.name}`;
  }
  return null;
}

const USAGE = [
  'usage: proof-gate <task>                         run checks and controls, write a receipt',
  '       proof-gate lock <task>                    pin the acceptance files (then commit .proof-gate/locks.json)',
  '       proof-gate <task> --rules-from <git-ref>  judge with proof-gate.json and the pins as committed at <git-ref>',
  'config: proof-gate.json in the current directory, see https://github.com/cachly-dev/proof-gate',
  'exit: 0 = green, 1 = red, 2 = refused',
].join('\n');

const args = process.argv.slice(2);
const positional = [];
let rulesFrom = process.env.PROOF_GATE_RULES_FROM || null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--rules-from') rulesFrom = args[++i] ?? '';
  else if (args[i].startsWith('--rules-from=')) rulesFrom = args[i].slice('--rules-from='.length);
  else positional.push(args[i]);
}
const [first, second] = positional;
const isLock = first === 'lock';
const taskId = isLock ? second : first;

if (first === '--help' || first === '-h' || first === 'help') {
  console.log(USAGE);
  process.exit(0);
}

if (!taskId || rulesFrom === '') {
  console.log(USAGE);
  process.exit(2);
}

if (isLock && rulesFrom) refuse(taskId, 'lock writes the working tree; --rules-from only applies when judging');

const config = rulesFrom ? readJsonAt(rulesFrom, CONFIG) : readJson(CONFIG);
if (!config?.tasks) {
  refuse(taskId, rulesFrom ? `cannot read ${CONFIG} with "tasks" at ${rulesFrom}` : `${CONFIG} missing or has no "tasks"`);
}
const task = config.tasks[taskId];
if (!task) refuse(taskId, `unknown task "${taskId}" in ${CONFIG}${rulesFrom ? ` at ${rulesFrom}` : ''}`);

const locked = task.locked ?? [];

if (isLock) {
  const missing = locked.filter((f) => !existsSync(f));
  if (missing.length) refuse(taskId, `cannot lock, file missing: ${missing.join(', ')}`);
  const locks = readJson(LOCKS) ?? {};
  locks[taskId] = Object.fromEntries(locked.map((f) => [f, hashFile(f)]));
  mkdirSync(DIR, { recursive: true });
  writeFileSync(LOCKS, `${JSON.stringify(locks, null, 2)}\n`);
  print(taskId, 0, `${locked.length} file(s) locked`, LOCKS, 'commit .proof-gate/locks.json');
}

const checks = task.checks ?? [];
const controls = task.controls ?? [];
if (!checks.length) refuse(taskId, 'no checks: nothing would be proven');
if (!controls.length) {
  refuse(taskId, 'no controls: a check nobody has seen fail is not a check yet (add one that must fail)');
}
for (const c of controls) {
  const name = c.name ?? c.run;
  if (c.expectExit !== undefined && (!Number.isInteger(c.expectExit) || c.expectExit === 0)) {
    refuse(taskId, `control "${name}": expectExit must be a non-zero whole number`);
  }
  if (c.expectOutput !== undefined) {
    try {
      new RegExp(c.expectOutput);
    } catch {
      refuse(taskId, `control "${name}": expectOutput is not a valid pattern`);
    }
  }
}

const pinned = (rulesFrom ? readJsonAt(rulesFrom, LOCKS) : readJson(LOCKS))?.[taskId];
if (locked.length && !pinned) {
  refuse(taskId, rulesFrom
    ? `locked files are not pinned at ${rulesFrom}: commit the lock there first`
    : `locked files are not pinned yet: run "proof-gate lock ${taskId}"`);
}

const problems = [];
for (const f of locked) {
  if (!existsSync(f)) problems.push(`locked file missing: ${f}`);
  else if (pinned[f] !== hashFile(f)) problems.push(`locked file changed: ${f}`);
}

const checkResults = problems.length ? [] : checks.map(run);
const controlResults = problems.length ? [] : controls.map(run);

for (const c of checkResults) {
  if (c.timedOut) problems.push(`check timed out: ${c.name}`);
  else if (c.exit !== 0) problems.push(`check failed (exit ${c.exit}): ${c.name}`);
}
let controlsOk = 0;
controlResults.forEach((c, i) => {
  const why = controlProblem(controls[i], c);
  c.expectExit = controls[i].expectExit;
  c.expectOutput = controls[i].expectOutput;
  c.ok = !why;
  if (why) problems.push(why);
  else controlsOk++;
});

const green = checkResults.filter((c) => c.exit === 0).length + controlsOk;
const total = checks.length + controls.length;
const code = problems.length ? 1 : 0;

// When judging by <ref>, say so if this branch carries different rules: they were not used.
let rulesNote = '';
if (rulesFrom) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (!same(readJson(CONFIG)?.tasks?.[taskId], task) || !same(readJson(LOCKS)?.[taskId], pinned)) {
    rulesNote = `judged by the rules at ${rulesFrom}; this branch changes ${CONFIG} or ${LOCKS}`;
  }
}

for (const c of [...checkResults, ...controlResults]) delete c.full;
const receipt = {
  task: taskId,
  verdict: code === 0 ? 'green' : 'red',
  at: new Date().toISOString(),
  commit: git(['rev-parse', 'HEAD']),
  dirty: git(['status', '--porcelain']) ? true : false,
  rulesFrom: rulesFrom ?? null,
  node: process.version,
  problems,
  checks: checkResults,
  controls: controlResults,
};
mkdirSync(posix.join(DIR, 'receipts'), { recursive: true });
const receiptPath = posix.join(DIR, 'receipts', `${taskId}.json`);
writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);

print(taskId, code, `${green}/${total}`, receiptPath.replace(/\\/g, '/'), problems[0] ?? rulesNote);
