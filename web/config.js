// Öffentliche Einstellungen der App.
// URL und Publishable Key sind absichtlich öffentlich – geschützt wird über die
// Zugriffsregeln in supabase/002_accounts_raeume.sql. Den Secret-Key NIE hier eintragen!

export const SUPABASE_URL = 'https://xcaoqjwduarajugbkzyl.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_HtbREyugLa1mgQWIrX9Z9g_1v4otxyc';

export const TIME_ZONE = 'Europe/Berlin';
export const CLIP_SECONDS = 5;

// Jeden Tag gleich. Muss zu berlin_slot() in der SQL-Datei und SLOTS in mac/clips.py passen.
export const WINDOWS = [
  { label: 'Mittags', start: 12, end: 15 },
  { label: 'Nachmittags', start: 16, end: 19 },
  { label: 'Abends', start: 20, end: 23 },
];

// Profilfarben (iOS-Systemfarben, dunkles Erscheinungsbild)
export const COLORS = ['#FFD60A', '#FF453A', '#30D158', '#0A84FF', '#BF5AF2', '#FF9F0A', '#64D2FF', '#FF375F', '#5E5CE6'];
