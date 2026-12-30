# ADR 0014: Each review comment names the rule that produced it

- Status: accepted
- Date: 2026-12-29

## Context

ADR 0009 left a seam for a per-comment rule (its item 4). A comment reported the rules its whole run cited (`source.rules`), not the one rule it came from, because the reviewer's output had no rule field. Since ADR 0010 a calling program can choose the rules each agent is given, so knowing which of its rules a comment enforces is worth more than before. Here, the rules an agent was given are the rules the server sent it in the prompt (`rulesSent`, stored as `agent_runs.rules_sent`), less any marked `skipped`.

A comment already says which agent, provider and model produced it, and the run's tokens (`agent`, `source.provider`, `source.model`, `source.runTokens`). Only the rule was missing.

## Decision

- **One optional rule per finding.** A reviewer's finding may carry `rule: { name, source }`, the same shape as one `rulesUsed` entry, with `source` either `project` or `default`. One rule, not a list: the comment answers "which rule produced this", and `source.rules` already lists every rule the run cited. The reviewer prompt asks for it on each finding that breaks a rule it was given, and to leave it out otherwise.
- **Only a rule the reviewer was given is kept.** When the finding is stored, its rule is matched exactly, by name and source, against the rules that agent was given (`brief.rules.rules`). Rules named as skipped count as not given. A match is stored on the finding (`findings.rule_name`, `findings.rule_source`); anything else is dropped and the finding is stored with no rule. This holds for built-in rules, the repo's own rules and a caller's rules (ADR 0010) alike. `agent_runs.raw_result` still holds the agent's answer as it gave it, a dropped rule included. Turned down: keeping a rule that was not given and flagging it, which makes every caller handle a second case for an agent's mistake; and failing the run, which throws away good findings over a label.
- **Optional, absent when none.** `ReviewComment.rule?` is there only when the finding kept a rule, and is left out otherwise, never `null`. It reaches the handle's events, `subscribe` and the SSE stream with no further change. This differs from `endLine` and `suggestedFix`, which are `| null`; an optional key keeps code that builds a whole `ReviewComment` compiling.
- **No per-comment tokens or model.** The model and tokens are already on every comment as `source.model` and `source.runTokens`, and they are honestly per run: one answer holds every finding. A per-comment token count would be made up, so none is added.
- **A malformed rule fails the schema.** `rule` is part of the reviewer's output schema, so a `null`, a source other than `project` or `default`, a missing `name` or an extra key fails the check like any other malformed field. The `claude -p` runner (`server/agents/cliRunner.ts`) gives Claude Code the schema (`--json-schema`), so it keeps to it while writing. A runner that checks the answer only afterwards pays for it: the hc runner asks the agent again, and the command-line tool runner of ADR 0011 (`server/agents/commandRunner.ts`) fails the run. So a bad `rule` costs a retry or the run.
- **The rule is the reviewer's own attribution.** It is checked only against the rules the reviewer was given. That does not prove the finding breaks that rule, and the PR's own content can steer which rule a reviewer names. A caller should not decide a merge on `comment.rule` alone.
- **A new contract test.** `server/review/findingRule.contract.test.ts` pins this, and the Contract guard (ADR 0009) freezes it like the others. Its only import from `server/review/` is `./api`. It pins: a rule the reviewer was given reaches the comment; a caller's own rule added through the `rules` option reaches it; a rule the reviewer was not given leaves the comment with no `rule` key; and the type of `rule` is optional, by name and source.
- **What the new contract test leans on.** Its fake runner is its own, in the test file; no new helper was added. It reuses, unchanged:
  - `server/testing/reviewApi.contract.fixtures.ts` (frozen by ADR 0009): `openReviewSession`, and the fixture repo and session it opens;
  - `server/testing/fixtures.ts`: `collect`.

  Through `openReviewSession` it leans on everything ADR 0009's list names. Changing one of those means adding a new contract file with new helpers, never editing the frozen ones.

## Consequences

- A caller can tell which of its rules each comment enforces, and can trust that the rule named is always one that reviewer was given.
- A reviewer that names a rule it was not given loses only the label, not the finding.
- Run-level `rulesUsed` is still stored as reported, unchecked; only the per-comment rule is checked.
- So a comment's `rule` need not appear in its `source.rules`, which comes from the run's `rulesUsed`.
- Nothing checks that rule names are unique within a caller's list, so two rules with the same name and source cannot be told apart on a comment.
- The web app does not show the rule yet.
