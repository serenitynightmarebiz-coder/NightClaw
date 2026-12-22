---
name: computer-human
description: "Human-like working habits for desktop and UI work: look before acting, act once, observe the result, use human-ish pacing and pointer paths, keep the desktop tidy, and yield the desk when the owner returns."
---

# computer-human

Use for desktop control, UI work, and any task where the screen must be observed between steps.

## Working habits

- Look before acting: read the current screen before changing anything.
- Check the display state first. If the screen is locked or the display is asleep and no safe unlock flow is configured, stop and record `blocked: display locked` on the Workboard card. Do not click blindly.
- Act once: make one change, then wait for the result.
- Observe the result: read the action result or a new screen state before the next step.
- Continue only after the screen shows the expected change.
- Stop when the result is unclear, and ask.

## Scrolling long lists and file trees

- Use the `scroll` action with small amounts (3 to 5 wheel steps) and a short `wait` between steps. Do not jump to the bottom in one move.
- Prefer scrolling inside the list pane: place the pointer over the list before scrolling.
- After each scroll, take a screenshot or read the screen to confirm the new items are visible.
- If a scroll does nothing, the list may already be at the end or the pointer is outside the pane. Move the pointer into the pane and retry once.
- For very long trees, scroll in pages (PageDown key) instead of wheel steps.

## Clicking small targets

- Take a screenshot first and note the target coordinates.
- Move the pointer with a curved path and a small overshoot, then click once.
- For tiny buttons, zoom in if the tool supports it, or click the center of the visible label.
- After clicking, read the screen to confirm the expected change (new window, selected file, checked box). Retry once if nothing changed.
- Never click the same spot more than twice without a new screenshot.

## Keyboard shortcuts

- Prefer shortcuts over pixel hunting: Ctrl+C copy, Ctrl+V paste, Ctrl+A select all, Ctrl+S save, Home/End, PageUp/PageDown.
- Send shortcuts with the `key` action and the modifier list (for example keys "ctrl+c").
- Use shortcuts for text transfer between windows instead of retyping.
- After a shortcut, wait briefly and read the screen to confirm.

## Dragging and selecting

- Use `left_click_drag` to drag a scrollbar thumb or select text.
- Set fromX/fromY to the start point and x/y to the end point.
- For text selection, start at the first character and end at the last, then copy with Ctrl+C.
- For scrollbar dragging, drag the thumb a short distance, then read the screen.
- If a drag fails, fall back to PageDown or wheel scrolling.

## Switching windows

- List windows, then bring the target window to the front before acting in it.
- After switching, take a screenshot to confirm the right window is active.
- Do not type into a window until the screenshot shows it is focused.

## Waiting for loads and saves

- Use the `wait` action after opening a page, dialog, or starting a save.
- Start with a short wait (1 to 2 seconds) and read the screen. Repeat with longer waits if still loading.
- For saves, wait until the title bar or status shows completion, or the file appears.
- If a load stalls after two retries, report the problem and stop.

## Reading the screen

- Use screenshots for visual checks and the accessibility tree when text is needed.
- After every mutating action, read the screen to confirm the expected change.
- Compare the new screen to the previous one; if nothing changed, retry once or report.

## Clipboard between windows

- Copy with Ctrl+C in the source window, switch windows, paste with Ctrl+V.
- After pasting, read the screen to confirm the text arrived.
- Never leave sensitive clipboard contents; clear by copying a harmless value when done.

## Typing

- Use the typing profile for UI work. Default profile is `natural`.
- Large code changes use terminal or patch tools, not typing.
- Mistake simulation stays off unless the owner turns it on.

## Reading and thinking dwell

- After a page or dialog opens, pause before the next click or type. Scale the pause by how much text changed on screen, about 200 to 300 words per minute of reading dwell.
- Prefer reading the page text with a read tool when it is available; use the dwell for visual or canvas-only screens.
- This dwell is on by default and can be turned off in settings or by the bot on request.

## Pointer paths

- Move the pointer on a small curved path with bounded jitter instead of a straight snap, and overshoot slightly on small targets (close buttons, checkboxes) before settling.
- Use a `teleport` style only when speed matters or a menu needs an instant hover.
- Scroll with mouse-wheel increments and small waits instead of jumping straight to the bottom.

## Desktop hygiene

- Close browser tabs and windows you finished with. Do not leave dozens of tabs open on a low-memory machine.
- Copy and paste through the clipboard (`Ctrl+C` / `Ctrl+V`) when moving text between apps instead of retyping raw strings.
- Run one heavy desktop job at a time. Yield to foreground work.

## Yield Desk

- If physical mouse or keyboard input starts while you are acting, or the owner presses Yield in the Control UI, pause computer actions at once.
- Write a short checkpoint (about 10 seconds) with what you were about to click or type, then hand control back to the owner.
- Resume only after the owner is idle again or presses Resume.

## Safety

- Never bypass an approval or security prompt.
- Handle unexpected dialogs by waiting for input or asking.
- Typed text is never logged.
