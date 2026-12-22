---
name: window-copy
description: "Copy text from one desktop window to another by reading the source window and typing it slowly, with a safe fallback when the desktop driver is unavailable."
---

# window-copy

Use this skill when you need to move text from one window into another window by typing it, instead of using the clipboard.

## How it works

1. Read the current state of the source window with the desktop driver.
2. Extract readable text from that state.
3. Type the text into the target window one word at a time at a slow human pace.
4. Pause briefly between words so the target app can keep up.

## Safe fallback

- If the desktop driver (cua-driver) is not installed or cannot open a display, do not fail the whole task.
- In that case, ask the user to copy the text manually, or use the clipboard (`Ctrl+C` / `Ctrl+V`) if both apps support it.
- You can still prepare the text to type by reading it from a file or a saved window state and printing it for the user.

## Command

Run:

```
nightclaw window-copy --from <source-window-id> --to <target-window-id> --wpm 40
```

If the driver is unavailable, the command fails with a clear error; fall back to manual copy.