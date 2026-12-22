# Human-style QA reports

Use this skill when the owner asks you to test a flow like a person, keep evidence, or check for UI regressions.

Do not only click through pages. Save a repeatable report for each run.

## Report contents

Use `openclaw/plugin-sdk/nightclaw-runtime` (`runHumanQaScenario`, `readHumanQaReport`, `compareHumanQaReports`). Each run saves:

- the scenario: id, title, and steps with `action` and `expected`;
- `report.json` with observed behavior for each step;
- `screenshots/<step>-before.png` and `screenshots/<step>-after.png` when capture is available;
- failures with the expected result, observed result, and error text;
- a comparison with the baseline report: new failures, fixed failures, unchanged failures, new screenshots, changed screenshots, removed screenshots, and the regression flag.

## Repeatable workflow

1. Write the scenario step list first. One clear yes/no expectation per step.
2. Run the scenario with the real tool or browser. Capture a before and an after screenshot for each visual step.
3. Save the report to a new output directory. Keep the previous report as the baseline.
4. Run the same scenario again after a change. Pass the previous report as `baseline`.
5. Treat a new failure or a changed screenshot as a regression. The CLI exits with code 1 when `nightclaw qa compare` finds a regression.
6. Read `report.json` before you claim success. Do not hide an expected failure.

## CLI

- Compare two saved reports: `openclaw nightclaw qa compare --baseline old/report.json --current new/report.json`
- Show one report: `openclaw nightclaw qa show --report report.json`

A scenario with no baseline records failed steps as `failed`. A failed step that was not failed in the baseline is a `regression`.
