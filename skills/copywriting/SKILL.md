# Copywriting workspace

Use this skill when the owner asks for marketing copy, launch posts, landing page text, emails, or social posts.

Keep all reusable inputs and versions in the NightClaw copywriting workspace. Do not start each request from a blank page.

## Workspace data

The workspace is a SQLite database at `OPENCLAW_STATE_DIR/nightclaw-copywriting.json` (or `NIGHTCLAW_COPYWRITING_FILE`). The runtime module is `openclaw/plugin-sdk/nightclaw-runtime` (`NightclawCopywritingWorkspace`).

Store these parts:

1. Brand voice profile: name, voice description, tone, reading level, banned words, preferred terms.
2. Audience profile: name, needs, pain points, language.
3. Research source links: title, `http` or `https` URL, note.
4. Brief: title, goal, platform, voice ID, audience ID, key messages, linked source IDs.
5. Draft versions: append a new immutable version for each revision. Never edit an old draft in place.
6. Fact checks: one status for each claim: `supported`, `unsupported`, or `needs-source`.
7. Platform outputs: rendered text, character count, platform limit, trimmed flag, output version.

## Workflow

1. Reuse an existing voice and audience profile if one fits. Create or update them only when needed.
2. Link the research sources that support the copy before you fact-check it.
3. Create a brief that names the goal, platform, voice, audience, and key messages.
4. Add each draft as a new version. Keep a short note for each revision.
5. Fact-check every claim. A claim is `supported` only when its URL is linked to the brief or workspace. If a claim has no URL, mark it `needs-source`. If the URL is not linked, mark it `unsupported`.
6. Render the result for the target platform. Respect the character limit and the voice preferred terms and banned words.
7. Report the fact-check findings and any unsupported claim to the owner. Do not hide an unsupported claim.

## Platform limits

- `x` and `twitter`: 280 characters
- `threads`: 500 characters
- `instagram`: 2200 characters
- `linkedin`: 3000 characters
- `bluesky`: 300 characters
- `email`, `blog`, `newsletter`: no default limit

Pass an explicit `limit` when a platform limit changes.
