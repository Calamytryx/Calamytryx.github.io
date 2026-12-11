// Supabase Realtime, used only to connect the control page to the OBS overlay on the hosted
// site (see relay.js). No sign-in and no stored data: just the anonymous public key.
//
// The project URL and public (anon / publishable) key come from /config.js, which the local
// server and the build script write from environment variables. Without it the OBS overlay
// only works through the local server (the mask.mk desktop app).

const SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

async function loadConfig() {
  try {
    const cfg = (await import('../config.js')).default || {};
    return cfg.supabaseUrl && cfg.supabaseAnonKey ? cfg : null;
  } catch { return null; }
}

/** { client } for Supabase Realtime, or null when it isn't set up (or the SDK can't load). */
export async function createCloud() {
  const cfg = await loadConfig();
  if (!cfg) return null;
  try {
    const { createClient } = await import(SDK);
    const client = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 10 } },
    });
    return { client };
  } catch (e) {
    console.warn('OBS link unavailable: could not load Supabase', e);
    return null;
  }
}
