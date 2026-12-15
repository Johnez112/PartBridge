/**
 * HTTP helpers: an error type with a status code and a wrapper that runs every API
 * handler inside a trace collector and adds the trace to the JSON response.
 */
import { runWithTrace, currentTrace } from '../db/router.js';

/** Error with an HTTP status code. */
export class HttpError extends Error {
  /**
   * Creates an HTTP error.
   * @param {number} status HTTP status code
   * @param {string} message message for the client
   * @param {object} [extra] extra fields for the JSON body
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/**
 * Wraps an async route handler: collects the database trace, sends the handler's return
 * value as JSON with a `trace` field, and turns thrown errors into JSON error responses.
 * @param {Function} handler async (req, res) => object
 * @returns {Function} Express middleware
 */
export function api(handler) {
  return (req, res) => runWithTrace(async () => {
    const started = performance.now();
    try {
      const data = await handler(req, res);
      if (res.headersSent) return;
      res.json({ ...data, trace: currentTrace(), ms: Math.round(performance.now() - started) });
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error(`[api] ${req.method} ${req.originalUrl}:`, err);
      res.status(status).json({ error: err.message, ...(err.extra || {}), trace: currentTrace(), ms: Math.round(performance.now() - started) });
    }
  });
}
