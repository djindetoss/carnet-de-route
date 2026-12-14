// Sélection du backend : Supabase si configuré, sinon mode démo local.
export async function createBackend(cfg) {
  if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
    const { createSupabaseBackend } = await import('./data-supabase.js');
    return createSupabaseBackend(cfg);
  }
  const { createLocalBackend } = await import('./data-local.js');
  return createLocalBackend();
}
