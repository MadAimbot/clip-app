// Öffentliche Einstellungen der App.
// URL und Publishable Key sind absichtlich öffentlich – geschützt wird über die
// Zugriffsregeln in supabase/schema.sql. Den Secret/Service-Role-Key NIE hier eintragen!

export const SUPABASE_URL = 'https://xcaoqjwduarajugbkzyl.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_HtbREyugLa1mgQWIrX9Z9g_1v4otxyc';

export const TIME_ZONE = 'Europe/Berlin';
export const CLIP_SECONDS = 5;

// Jeden Tag gleich. Muss zu berlin_slot() in supabase/schema.sql passen.
export const WINDOWS = [
  { start: 13, end: 16 },
  { start: 16, end: 19 },
  { start: 19, end: 22 },
];
