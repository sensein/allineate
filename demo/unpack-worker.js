// Unpacks chunks for unpack.js: one message in, one out, in the order they come.
import { unpackChunk } from './unpack.js';

self.onmessage = ({ data: { id, buf, n, part } }) => {
  try { const values = unpackChunk(buf, n, part); self.postMessage({ id, values }, [values.buffer]); } catch (e) { self.postMessage({ id, error: String((e && e.message) || e) }); }
};
