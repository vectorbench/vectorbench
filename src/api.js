// Talks to the arena API (worker/index.js). Every failure becomes an ApiError
// whose message is ready to show.

export class ApiError extends Error {
  constructor(message, status, code, data = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data; // the rest of what the server said, if anything
  }
}

export async function api(path, body) {
  let response;
  try {
    response = await fetch(
      path,
      body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { headers: { Accept: 'application/json' } },
    );
  } catch {
    throw new ApiError('Can’t reach VectorBench. Check your connection, then try again.', 0, 'offline');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {}
  if (!response.ok) {
    throw new ApiError(data?.error ?? 'Something broke on our side. Try again in a moment.', response.status, data?.code, data);
  }
  return data;
}

export const count = (n) => n.toLocaleString('en-US');

/** "1st", "2nd", "3rd", "11th". */
export function ordinal(n) {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
}
