---
name: port-code
description: "Port selected code from one repository to another without changing the source, plus a shadow-workspace experiment mode for risky refactors and unfamiliar libraries."
---

# port-code

Port code between repositories without changing the source repository.

## Flow

1. Read the target repository rules and find the owning files.
2. Read only the needed source files or symbols. Search first.
3. Check licenses and scan for secrets, keys, `.env` files, credentials, and large binaries. Refuse to copy them.
4. Map each source unit to a target file. Adapt names, imports, tests, and conventions. Check whether the target already has an equivalent helper.
5. Change only the target. Use an isolated worktree when the target needs isolation.
6. Run the target's focused tests, typecheck, or build.
7. Check the diff for source-repo changes, secrets, and unrelated edits.
8. Record source repository, commit, files, license, and verification in the task checkpoint and commit or PR notes.

## Shadow workspace experiment mode

- For a risky refactor or an unfamiliar library, create a temporary git worktree (or scratch clone) first.
- Try the approach and run the focused tests there.
- If it fails or gets messy, delete the worktree cleanly and keep only a short lesson learned on the Workboard card.
- Do not touch the real checkout until the experiment passes.

## Stop and ask

- Stop and ask when a license is missing or incompatible.
- Stop and ask when a needed file is secret.
- Stop and ask when the target design conflicts with a direct copy.
