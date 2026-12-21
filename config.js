/* G&S Counter — site config.
   Fill these two in from Supabase: Project Settings → API.
   The anon key is meant to be public; row-level security in schema.sql is what
   protects the data, so only allow-listed steward emails can read or write it. */
window.GS_CONFIG = {
  SUPABASE_URL: "https://etusezzqkjvbyackadag.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_l39cEER1HlCOOZ_rBXS9HQ_EElvijk5",

  HOME_ON_START: true,
  REQUIRE_SIGN_IN: true,
  PUBLIC_ACCESS_UNTIL: "2026-11-08T13:00:00Z", // 00:00 Monday Nov 9 (Melbourne); open through Sunday Nov 8.

  // Studios the counter can be set to. id is stored on every sale — don't
  // rename ids later. A studio that closes comes out of here and goes into
  // PAST_STUDIOS, so old sales keep their name instead of reading as "—".
  STUDIOS: [
    { id: "hawthorn", name: "Hawthorn", addr: "140 Auburn Road" },
  ],
  PAST_STUDIOS: [
    { id: "mont-albert", name: "Mont Albert", addr: "2 Churchill Street", closed: "2026-12" },
  ],
};
