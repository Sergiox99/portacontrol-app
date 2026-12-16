```javascript
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  console.warn('Portacontrol: faltan VITE_SUPABASE_URL o VITE_SUPABASE_PUBLISHABLE_KEY.');
}

export const supabase = SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    })
  : null;

// Convierte el nombre de usuario en un identificador interno para Supabase Auth.
export const usernameToAuthEmail = (username) => {
  const normalized = String(username || '').trim().toLowerCase();
  return `${normalized}@users.portacontrol.app`;
};
```