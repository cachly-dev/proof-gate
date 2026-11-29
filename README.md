# proof-gate

[![test](https://github.com/cachly-dev/proof-gate/actions/workflows/test.yml/badge.svg)](https://github.com/cachly-dev/proof-gate/actions/workflows/test.yml)

**A task is done when `proof-gate <task>` exits 0. Not when the AI writes "done".**

My AI once told me, with real confidence, that it had added a safety check.
It had. The check was green. It had been green since the day it was written,
and it would have stayed green if I had deleted the feature it was guarding.
A check that has never said no is a very polite decoration.

proof-gate is one file with no dependencies. It does three things:

1. **Runs your checks** (tests, build, lint, anything with an exit code).
2. **Runs your controls**, which must *fail*. A control is the same check pointed
   at something that is supposed to be wrong. If a control passes, the gate says
   red: your check cannot say no.
3. **Locks the acceptance tests.** You pin them with a hash. If the AI "fixes"
   the test instead of the code, the gate says red.

Then it writes a receipt: commit, time, every command and its exit code. Your AI
pastes the receipt instead of the word "done".

## Try it in two minutes

The fastest way: clone the repo and run the [rate-limit example](examples/rate-limit), which also shows the three ways agents fake a green result and what the gate prints for each.

In your own project:

```bash
npx github:cachly-dev/proof-gate lock rate-limit     # you pin the acceptance files once, then commit
npx github:cachly-dev/proof-gate rate-limit          # anyone (human or AI) runs this
```

```
TASK: rate-limit
GATE: 0 (2/2)
RECEIPT: .proof-gate/receipts/rate-limit.json
NOTE: -
```

`proof-gate.json` in your project root:

```json
{
  "tasks": {
    "rate-limit": {
      "locked": ["test/rate-limit.test.mjs"],
      "checks": [
        { "name": "acceptance", "run": "node --test test/rate-limit.test.mjs" }
      ],
      "controls": [
        {
          "name": "says no to the version without the limit",
          "run": "node --test test/rate-limit.test.mjs",
          "env": { "RATE_LIMIT_DISABLED": "1" },
          "expectExit": 1,
          "expectOutput": "call 6 must be refused"
        }
      ]
    }
  }
}
```

Exit codes: `0` green, `1` red, `2` refused. Refused means the setup is incomplete
(no controls, files not pinned, unknown task) and nothing was judged. Refused is
never green.

## Put this in CLAUDE.md / AGENTS.md

```markdown
## Done means
- A task is done when `npx github:cachly-dev/proof-gate <task>` exits 0. Paste its four lines.
- Never edit files listed under "locked". If the test is wrong, stop and say so.
- If a control passes, fix the check, not the control.
- "It should work" is a plan, not a result. Run it.
```

## Why controls

Every guard we ever trusted and later regretted had the same history: nobody had
seen it fail. So the gate refuses to start without at least one control per task.
Writing one takes a minute: run the same test with the feature switched off, with
an old fixture, or against a file that is known to be broken.

## Controls that say how they must fail

A control passes when its command exits non-zero. That alone is weak: a control
that crashes, or fails because a file is missing, also exits non-zero, and the
gate would count it as a control that said no for the right reason.

So a control can name its reason:

- `expectExit`: the exact exit code it must end with.
- `expectOutput`: a pattern that must appear in its output, for example the
  assertion message of the test that is supposed to fail.

```
TASK: rate-limit
GATE: 1 (1/2)
RECEIPT: .proof-gate/receipts/rate-limit.json
NOTE: control failed for the wrong reason (output has no match for "call 6 must be refused"): says no to the version without the limit
```

Many test runners exit 1 for a failed assertion and for a crash alike, so
`expectOutput` is usually the one that tells them apart. Controls without these
fields work as before.

## Keep the rules out of the agent's reach

`proof-gate lock` writes the pins into `.proof-gate/locks.json`. An agent with a
shell can run it too, and can edit `proof-gate.json`. On your own machine the
re-lock shows up in the diff. In CI you can make it irrelevant: judge the branch
by the rules as they are committed on the base branch.

```bash
npx github:cachly-dev/proof-gate rate-limit --rules-from origin/main
```

With `--rules-from <git-ref>` (or `PROOF_GATE_RULES_FROM`), the task and its pins
come from `<git-ref>`. Only the code comes from the branch. A re-lock or an edited
`proof-gate.json` in the branch changes nothing, and the NOTE line says when the
branch carries rules that were not used. A new task or a new pin therefore has to
land on the base branch first, the same way you would merge any rule change.

In GitHub Actions:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- run: npx github:cachly-dev/proof-gate rate-limit --rules-from origin/${{ github.base_ref }}
```

Add a `CODEOWNERS` entry so that changes to the rules need a human review:

```
/proof-gate.json @your-team
/.proof-gate/locks.json @your-team
```

## What it is not

- Not a test runner. It calls yours.
- Not an AI judge. Everything it decides comes from an exit code.
- Receipts contain the last 20 lines of each command's output. Keep secrets out of
  your test output, or keep `.proof-gate/receipts/` out of git.

## Where it comes from

A larger internal harness for delegating work to coding agents, where the rule
"done means the gate says 0" replaced long checklists in prompts. This is the
small, portable core of it.

## The full version (free)

proof-gate is the light version. The full method is the **Agent Proof Kit**:
acceptance written before the work starts, a task pack template, a ladder from
the smallest model upwards, a ledger script that counts the red runs per task,
rules to paste into CLAUDE.md or AGENTS.md, and a GitHub Actions workflow. One
ZIP, MIT, free.

Leave your email at
[cachly.dev/forge](https://cachly.dev/forge?utm_source=github&utm_medium=readme&utm_campaign=proof-gate)
and the download link arrives after you confirm. One mail, no series.

MIT. Made by Heinrich Neb (cachly.dev).
