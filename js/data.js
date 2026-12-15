// Sélection du backend : Supabase si configuré, sinon mode démo local.
export async function createBackend(cfg) {
  // « ?demo » dans l'URL force le mode démo (données fictives, locales au navigateur).
  const demo = new URLSearchParams(location.search).has('demo');
  if (!demo && cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
    const { createSupabaseBackend } = await import('./data-supabase.js');
    return createSupabaseBackend(cfg);
  }
  const { createLocalBackend } = await import('./data-local.js');
  return createLocalBackend();
}
