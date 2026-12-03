// Makes text that came from outside (a submitter, a producer, an email, an X
// post) safe to print in the operator's terminal. Left raw, it could carry
// escape sequences that clear the screen, rewrite earlier lines or disguise a
// link, and bidi overrides that reorder what a line appears to say.

// C0 controls other than newline and tab, DEL, the C1 controls, and the bidi
// embedding, override and isolate characters.
const UNSAFE = /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩]/g;

/** `s` with every character that could steer the terminal replaced by "?". */
export function clean(s) {
  return String(s ?? '').replace(UNSAFE, '?');
}

/**
 * clean() for a value that belongs on one line of a listing: a newline or a
 * tab in it becomes a space, so it can't pose as a row of its own.
 */
export function line(s) {
  return clean(s).replace(/[\n\t]/g, ' ');
}
