// `/factory ...` commands in issue and pull request comments.

export const COMMANDS = ["feedback", "reject", "retry", "status"];
const WRITE_PERMISSIONS = new Set(["admin", "maintain", "write"]);

// Parses the first line of a comment. Returns null when it is not a /factory command.
export function parseCommand(body) {
  const first = String(body ?? "").replace(/\r\n/g, "\n").trimStart().split("\n")[0];
  const match = /^\/factory(?:\s+(\S+))?(?:\s+([\s\S]*))?$/.exec(first.trim());
  if (!match) return null;
  const name = (match[1] ?? "").toLowerCase();
  // The argument is the rest of the comment: first-line text plus any following lines.
  const rest = String(body).replace(/\r\n/g, "\n").trimStart().split("\n").slice(1).join("\n");
  const arg = [match[2] ?? "", rest].filter((part) => part.trim()).join("\n").trim();
  if (!COMMANDS.includes(name)) return { name: "unknown", arg: name };
  if (name === "feedback" && !arg) return { name: "invalid", arg: "/factory feedback needs text" };
  return { name, arg };
}

// Only users with write access may give commands; their plain comments are also
// passed to agents (as data) next to the issue author's.
export function hasWriteAccess(permission) {
  return WRITE_PERMISSIONS.has(permission);
}
