// Authentik single sign-on for backup.heaventreeadmin.com.
//
// Traefik puts Authentik (forward auth) in front of the app. After an Authentik login it
// forwards the person's email in X-authentik-email and adds X-Hta-Proxy-Secret; it blanks
// both headers on anything coming from outside. The email is trusted only when the secret
// matches HTA_PROXY_SECRET. No secret configured = SSO off (normal login keeps working).
import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { storage } from '../storage';
import logger from '../utils/logger';

export const signOutUrl = () => process.env.AUTHENTIK_SIGN_OUT_URL || '/outpost.goauthentik.io/sign_out';

export function authentikEmail(req: Request): string | null {
  const expected = process.env.HTA_PROXY_SECRET || '';
  if (!expected) return null;
  const given = String(req.headers['x-hta-proxy-secret'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const email = String(req.headers['x-authentik-email'] || '').trim().toLowerCase();
  return email || null;
}

// Signs the Authentik user in as the McCloud user whose username is that email.
// Never creates users. A session that belongs to somebody else is ended first.
export async function authentikSingleSignOn(req: Request, res: Response, next: NextFunction) {
  const email = authentikEmail(req);
  if (!email) return next();

  // Usernames are stored lowercase (they are the team's email addresses), so compare exactly.
  const current = String(req.session.user?.username || '');
  if (req.session.authenticated && current === email) return next();

  // The proxy names a different person (or nobody is signed in yet): start a fresh session
  // before anything else, so nothing from the previous one (login, OAuth tokens/states)
  // survives, even if the lookup below fails or finds no account.
  req.session.regenerate(async (err) => {
    if (err) return next(err);
    try {
      const user = await storage.getUserByUsername(email);
      if (!user) return next();
      req.session.authenticated = true;
      req.session.user = { username: user.username, role: (user as any).role };
      (req.session as any).viaAuthentik = true;
      logger.info('Authentik SSO login', { username: user.username });
      req.session.save((saveErr) => next(saveErr));
    } catch (error) {
      logger.error('Authentik SSO lookup failed', { error: error instanceof Error ? error.message : String(error) });
      return next(error);
    }
  });
}
