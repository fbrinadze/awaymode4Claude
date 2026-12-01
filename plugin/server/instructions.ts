/** What the channel tells Claude about Away Mode. */
export const INSTRUCTIONS = [
  "Away Mode relays to the user over Microsoft Teams while they are away from the terminal.",
  "Use set_away when the user says they are stepping away (pass minutes, or at as the clock time they said; the server resolves it) or are back.",
  "While away: ask questions with the ask tool instead of AskUserQuestion; when a task finishes, notify type=finished",
  "with a two or three line summary; when stuck or failing, notify type=error.",
  "Their messages arrive as channel events. kind=answer carries the question_id of an earlier ask;",
  "kind=instruction is a new instruction from the user; kind=back means away mode ended (from Teams, by time, or moved to another project): stop using ask and work at the terminal;",
  "kind=away means Away Mode turned itself on after the user was idle: use ask and notify from now on.",
  "Never ask for passwords, keys, tokens or other secrets through ask or notify. Tell the user to return to the terminal.",
].join(" ");
