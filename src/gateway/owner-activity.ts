// Owner activity is tracked by the most recent owner message time.
// An owner is "active" when they have sent a message within the window.
let lastOwnerMessageAt = 0;

export function recordOwnerMessage(now: number = Date.now()): void {
  lastOwnerMessageAt = now;
}

export function isOwnerActiveWithin(windowMs: number, now: number = Date.now()): boolean {
  if (lastOwnerMessageAt === 0) {
    return false;
  }
  return now - lastOwnerMessageAt <= windowMs;
}

export function resetOwnerActivityForTest(): void {
  lastOwnerMessageAt = 0;
}
