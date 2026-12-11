// What someone pastes from a password reset email. It holds either a 6-digit
// code or a link, depending on the project's email template
// (supabase/README.md, step 3). The app can't open the link itself, so it's
// pasted: either the link, or the address of the page it opened, if it was
// clicked (which uses the link up, but that address carries the signed-in session).

const CODE = /^\d{6,10}$/;

function param(text, name) {
  return text.match(new RegExp(`[?&#]${name}=([^&#\\s]+)`))?.[1];
}

// Returns { code }, { tokenHash }, { session: { access_token, refresh_token } }
// or { expired: true }; null if it's none of these.
export function parseReset(input) {
  let text = String(input ?? '').trim();
  const digits = text.replace(/[\s-]/g, '');
  if (CODE.test(digits)) return { code: digits };

  // Some mail programs wrap links in their own, with the real one encoded inside.
  for (let i = 0; i < 3; i++) {
    if (param(text, 'error_code') || param(text, 'error_description')) return { expired: true };
    if (param(text, 'type') === 'recovery') {
      const access_token = param(text, 'access_token');
      const refresh_token = param(text, 'refresh_token');
      if (access_token && refresh_token) return { session: { access_token, refresh_token } };
      const tokenHash = param(text, 'token_hash') || param(text, 'token');
      if (tokenHash) return { tokenHash };
    }
    try {
      text = decodeURIComponent(text);
    } catch {
      return null; // not encoded, so there's nothing inside
    }
  }
  return null;
}
