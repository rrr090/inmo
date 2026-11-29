// How far the server's clock is from this computer's. Sync stamps changes by
// the server's clock (src-tauri/src/sync.rs), so a computer whose clock is set
// wrong doesn't decide which edit wins, and study rooms (rooms.js) need every
// member's timer on the same schedule.
//
// Measured with server_time_ms() in supabase/schema.sql: the server's time is
// taken to be halfway through the round trip.

const REMEASURE_MS = 30 * 60 * 1000;

let offset = 0;
let measuredAt = 0;
let measuring = null;

// Measures again if the last measurement is older than half an hour (or
// `force`). Never throws: without a measurement the offset stays as it was.
export function measureOffset(sb, force = false) {
  if (!force && measuredAt && Date.now() - measuredAt < REMEASURE_MS) return Promise.resolve(offset);
  if (measuring) return measuring;
  measuring = (async () => {
    try {
      const t0 = Date.now();
      const { data, error } = await sb.rpc('server_time_ms');
      const t1 = Date.now();
      if (error) throw error;
      const server = Number(data);
      if (!Number.isFinite(server)) throw new Error('No server time');
      offset = Math.round(server - (t0 + t1) / 2);
      measuredAt = t1;
      await window.api.syncSetClockOffset(offset);
    } catch (err) {
      // An older server without server_time_ms(): sync works as before.
      console.warn('Could not measure the server clock:', err);
    } finally {
      measuring = null;
    }
    return offset;
  })();
  return measuring;
}

// Now (Unix ms) by the server's clock.
export function serverNow() {
  return Date.now() + offset;
}

// Turns a server time (Unix ms) into this computer's clock.
export function toLocalMs(serverMs) {
  return serverMs - offset;
}
