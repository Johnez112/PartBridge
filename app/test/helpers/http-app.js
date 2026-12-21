/**
 * Test helper: starts an Express app on an ephemeral port and returns a tiny fetch wrapper.
 */
import express from 'express';

/**
 * Starts an Express app with JSON parsing and the given mounts.
 * @param {Array<[string, object]>} mounts [path, router] pairs
 * @returns {Promise<{call: Function, close: Function}>} client
 */
export async function startApp(mounts) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  for (const [path, router] of mounts) app.use(path, router);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    /**
     * Sends a request and parses the JSON body.
     * @param {string} method HTTP method
     * @param {string} path path
     * @param {{headers?: object, body?: *}} [opts] options
     * @returns {Promise<{status: number, body: object}>} response
     */
    async call(method, path, { headers = {}, body } = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
