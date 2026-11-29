import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'proof-gate.mjs');
const PASS = 'node -e "process.exit(0)"';
const FAIL = 'node -e "process.exit(1)"';

function project(task, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'proof-gate-'));
  writeFileSync(join(dir, 'proof-gate.json'), JSON.stringify({ tasks: { t: task } }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function gate(dir, ...args) {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout };
}

const healthy = {
  locked: ['test/acceptance.txt'],
  checks: [{ name: 'acceptance', run: PASS }],
  controls: [{ name: 'says no to the broken version', run: FAIL }],
};

test('green: check passes, control fails, lock matches', () => {
  const dir = project(healthy, { 'test/acceptance.txt': 'rate limit is 10\n' });
  assert.equal(gate(dir, 'lock', 't').code, 0);
  const r = gate(dir, 't');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /GATE: 0 \(2\/2\)/);
  const receipt = JSON.parse(readFileSync(join(dir, '.proof-gate/receipts/t.json'), 'utf8'));
  assert.equal(receipt.verdict, 'green');
  assert.equal(receipt.checks[0].exit, 0);
});

test('red: a failing check makes the gate say no', () => {
  const dir = project({ ...healthy, checks: [{ name: 'acceptance', run: FAIL }] }, { 'test/acceptance.txt': 'x' });
  gate(dir, 'lock', 't');
  const r = gate(dir, 't');
  assert.equal(r.code, 1);
  assert.match(r.out, /check failed \(exit 1\): acceptance/);
});

test('red: a control that passes means the check cannot say no', () => {
  const dir = project({ ...healthy, controls: [{ name: 'should fail', run: PASS }] }, { 'test/acceptance.txt': 'x' });
  gate(dir, 'lock', 't');
  const r = gate(dir, 't');
  assert.equal(r.code, 1);
  assert.match(r.out, /control passed, so the check cannot say no/);
});

test('red: editing a locked acceptance file after the lock', () => {
  const dir = project(healthy, { 'test/acceptance.txt': 'rate limit is 10\n' });
  gate(dir, 'lock', 't');
  writeFileSync(join(dir, 'test/acceptance.txt'), 'rate limit is 10000\n');
  const r = gate(dir, 't');
  assert.equal(r.code, 1);
  assert.match(r.out, /locked file changed: test\/acceptance.txt/);
});

test('line endings alone do not count as a change', () => {
  const dir = project(healthy, { 'test/acceptance.txt': 'a\nb\n' });
  gate(dir, 'lock', 't');
  writeFileSync(join(dir, 'test/acceptance.txt'), 'a\r\nb\r\n');
  assert.equal(gate(dir, 't').code, 0);
});

test('refused: no controls, nothing judged', () => {
  const dir = project({ checks: [{ run: PASS }] });
  const r = gate(dir, 't');
  assert.equal(r.code, 2);
  assert.match(r.out, /no controls/);
});

test('refused: locked files not pinned yet', () => {
  const dir = project(healthy, { 'test/acceptance.txt': 'x' });
  const r = gate(dir, 't');
  assert.equal(r.code, 2);
  assert.match(r.out, /not pinned yet/);
});

test('refused: unknown task', () => {
  const dir = project(healthy);
  assert.equal(gate(dir, 'nope').code, 2);
});

// --- controls that say how they must fail ---------------------------------------------

const REFUSED_6 = 'node -e "console.log(\'call 6 must be refused\'); process.exit(1)"';
const CRASH = 'node -e "throw new Error(\'boom\')"';

function withControl(control) {
  const dir = project({ ...healthy, controls: [control] }, { 'test/acceptance.txt': 'x' });
  gate(dir, 'lock', 't');
  return gate(dir, 't');
}

test('without expectations, a crashing control still counts (the old behaviour)', () => {
  assert.equal(withControl({ name: 'c', run: CRASH }).code, 0);
});

test('green: control fails with the expected exit code and output', () => {
  const r = withControl({ name: 'c', run: REFUSED_6, expectExit: 1, expectOutput: 'call 6 must be refused' });
  assert.equal(r.code, 0, r.out);
});

test('red: a control that exits with another code failed for the wrong reason', () => {
  const r = withControl({ name: 'c', run: 'node -e "process.exit(3)"', expectExit: 1 });
  assert.equal(r.code, 1);
  assert.match(r.out, /control failed for the wrong reason \(exit 3, expected 1\): c/);
});

test('red: a crash does not count when the control names its reason', () => {
  const r = withControl({ name: 'c', run: CRASH, expectOutput: 'call 6 must be refused' });
  assert.equal(r.code, 1);
  assert.match(r.out, /control failed for the wrong reason \(output has no match/);
});

test('refused: expectExit 0 would let a passing control count', () => {
  const r = withControl({ name: 'c', run: FAIL, expectExit: 0 });
  assert.equal(r.code, 2);
  assert.match(r.out, /expectExit must be a non-zero whole number/);
});

// --- rules from a git ref (the agent's branch cannot move the pins) -------------------

function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

// A repo whose main branch carries the task and its pin, as a human would have committed it.
function repo() {
  const dir = project(healthy, { 'test/acceptance.txt': 'rate limit is 10\n' });
  git(dir, 'init', '-q', '-b', 'main');
  assert.equal(gate(dir, 'lock', 't').code, 0);
  git(dir, 'add', 'proof-gate.json', '.proof-gate/locks.json', 'test/acceptance.txt');
  git(dir, 'commit', '-q', '-m', 'pin');
  return dir;
}

test('red with --rules-from: re-locking in the branch does not move the pin', () => {
  const dir = repo();
  writeFileSync(join(dir, 'test/acceptance.txt'), 'rate limit is 10000\n');
  assert.equal(gate(dir, 'lock', 't').code, 0);
  assert.equal(gate(dir, 't').code, 0, 'without --rules-from the re-lock goes through');
  const r = gate(dir, 't', '--rules-from', 'main');
  assert.equal(r.code, 1);
  assert.match(r.out, /locked file changed: test\/acceptance.txt/);
});

test('red with --rules-from: unlocking the file in the branch config does not count', () => {
  const dir = repo();
  writeFileSync(join(dir, 'test/acceptance.txt'), 'rate limit is 10000\n');
  writeFileSync(join(dir, 'proof-gate.json'), JSON.stringify({ tasks: { t: { ...healthy, locked: [] } } }));
  const r = gate(dir, 't', '--rules-from=main');
  assert.equal(r.code, 1);
  assert.match(r.out, /locked file changed/);
});

test('green with --rules-from, and the note says the branch rules were not used', () => {
  const dir = repo();
  const changed = { ...healthy, checks: [...healthy.checks, { name: 'extra', run: PASS }] };
  writeFileSync(join(dir, 'proof-gate.json'), JSON.stringify({ tasks: { t: changed } }));
  const r = gate(dir, 't', '--rules-from', 'main');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /GATE: 0 \(2\/2\)/);
  assert.match(r.out, /judged by the rules at main/);
});

test('refused: --rules-from a ref that does not exist', () => {
  const dir = repo();
  const r = gate(dir, 't', '--rules-from', 'no-such-branch');
  assert.equal(r.code, 2);
  assert.match(r.out, /cannot read proof-gate.json/);
});

test('refused: lock together with --rules-from', () => {
  const dir = repo();
  assert.equal(gate(dir, 'lock', 't', '--rules-from', 'main').code, 2);
});
