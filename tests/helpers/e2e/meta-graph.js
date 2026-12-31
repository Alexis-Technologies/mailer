// Not ported: what the live runs of ./meta share: a call of the Graph API, and
// whether a token or the 24 hours after a person's message have run out.
const GRAPH = 'https://graph.facebook.com/v27.0';
// The window of a person's last message, less an hour for the run.
const WINDOW_MILLISECONDS = 23 * 60 * 60_000;

const callGraph = async (method, path, token, { body } = {}) => {
  const isForm = body instanceof FormData;
  const response = await fetch(`${GRAPH}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined && !isForm && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined || isForm ? body : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (response.ok) return json;
  const { message = `HTTP ${response.status}`, code } = json.error ?? {};
  throw Object.assign(new Error(`Meta: ${message}`), { code });
};

// Whether Meta refuses a token: those of its console run out, some in hours. A
// token of a page may not read the page, which is another refusal.
const isRefused = async (token) => {
  try {
    await callGraph('GET', 'me?fields=id', token);
    return false;
  } catch (error) {
    if (error.code === undefined) throw error;
    return error.code === 190;
  }
};

const isWindowOpen = (wroteAt) => Date.now() - Date.parse(wroteAt) < WINDOW_MILLISECONDS;

module.exports = { callGraph, isRefused, isWindowOpen };
