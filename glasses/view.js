/** Pure view logic: state in, three strings out. No SDK, so it runs in tests. */

export const VISIBLE = 6;
const LINE = 42;

const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);

export function moveCursor(cursor, delta, count) {
  return Math.max(0, Math.min(Math.max(count - 1, 0), cursor + delta));
}

/** Keep the highlight on the same item when the agent sends an updated list. */
export function carryCursor(oldScreen, newScreen, cursor) {
  const id = oldScreen?.items[cursor]?.id;
  const at = newScreen?.items.findIndex((i) => i.id === id) ?? -1;
  return at >= 0 ? at : moveCursor(cursor, 0, newScreen?.items.length ?? 0);
}

export function render({ screen, note, thinking, listening, offline }, cursor) {
  const items = screen?.items ?? [];
  let head = screen?.title || "Atlas";
  let body = screen?.body || "";
  if (items.length) {
    const start = Math.max(0, Math.min(cursor - Math.floor(VISIBLE / 2), items.length - VISIBLE));
    body = items
      .slice(start, start + VISIBLE)
      .map((it, i) => {
        const box = it.done === undefined ? "" : it.done ? "[x] " : "[  ] ";
        return `${start + i === cursor ? "> " : "   "}${start + i + 1}. ${box}${clip(it.text, LINE)}`;
      })
      .join("\n");
    head += `  ${cursor + 1}/${items.length}`;
  }
  const status = offline
    ? "Reconnecting..."
    : listening
      ? "Listening..."
      : thinking
        ? "Thinking..."
        : items.length
          ? "Tap: select   Hold: talk"
          : "Hold to talk";
  // Atlas's last words stay readable while the mic is open for the next thing
  const foot = `${note ? clip(note, 110) : ""}\n${status}`;
  // Empty strings are not valid container content
  return { head: clip(head, 50), body: body || " ", foot };
}
