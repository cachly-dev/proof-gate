# Changelog

## 0.2.0

- Controls can name how they must fail: `expectExit` and `expectOutput`. A control
  that crashes no longer counts as a control that said no for the right reason.
  Controls without these fields behave as before.
- `--rules-from <git-ref>` (or `PROOF_GATE_RULES_FROM`) takes `proof-gate.json`
  and the pins from a git ref, so a re-lock or an edited config in the branch
  under test changes nothing. The receipt records the ref.

## 0.1.0

- First release: checks, controls that must fail, locked acceptance files, receipts.
