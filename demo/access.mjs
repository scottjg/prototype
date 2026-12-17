import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const page = readFileSync(new URL('./login.html', import.meta.url), 'utf8');
const derive = promisify(pbkdf2);
const seconds = 24 * 60 * 60;
const cookie = '__Host-cad_session';
const hash = (password, salt) => derive(password, salt, 600000, 32, 'sha256');

export async function passwordHash(password) {
  if (password.length < 12 || password.length > 256)
    throw Error('Use a password of 12 to 256 characters.');
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await hash(password, salt)).toString('hex');
}

// Sessions are opaque and live only in this process. Restarting or changing
// the shared password invalidates every previously issued session.
export function accessGate(origin, verifier) {
  if (!/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(verifier))
    throw Error('A valid DEMO_PASSWORD_HASH is required.');
  const [salt, digest] = verifier.split(':');
  const sessions = new Map(),
    attempts = new Map();
  let reset = 0,
    total = 0;
  function limited(ip) {
    const now = Date.now();
    if (now >= reset) {
      reset = now + 60000;
      total = 0;
      attempts.clear();
      for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
    }
    const count = attempts.get(ip) || 0;
    if (count >= 6 || total >= 30) return true;
    attempts.set(ip, count + 1);
    total++;
    return false;
  }
  return async function authorize(req, res) {
    const id = req.headers.cookie
      ?.split(/;\s*/)
      .find((s) => s.startsWith(cookie + '='))
      ?.slice(cookie.length + 1);
    const authenticated = sessions.get(id) > Date.now();
    const path = req.url.split('?')[0];
    const redirect = (location) => {
      res.writeHead(303, { Location: location });
      res.end();
      return false;
    };
    const setSession = (value, age) =>
      res.setHeader(
        'Set-Cookie',
        cookie + '=' + value + '; Max-Age=' + age + '; Path=/; HttpOnly; Secure; SameSite=Lax',
      );
    function form(status, error = '') {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        'X-Robots-Tag': 'noindex, nofollow',
      });
      res.end(page.replace('<!--error-->', error));
      return false;
    }
    // Preserve demo selections on the home page. Never accept a redirect
    // destination from the visitor, only a query appended to a fixed path.
    const query = (uri) => uri?.match(/\?[^#\r\n]*/)?.[0] || '';
    if (path === '/login' || path === '/logout') {
      if (path === '/login' && req.method === 'GET')
        return authenticated ? redirect('/' + query(req.url)) : form(200);
      if (req.method !== 'POST' || req.headers.origin !== origin) {
        res.writeHead(403).end();
        return false;
      }
      if (path === '/logout') {
        sessions.delete(id);
        setSession('', 0);
        return redirect('/login');
      }
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
      if (limited(ip)) {
        res.setHeader('Retry-After', Math.max(1, Math.ceil((reset - Date.now()) / 1000)));
        return form(429, 'Too many attempts. Try again in a minute.');
      }
      if (
        req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded' ||
        !(Number(req.headers['content-length']) <= 4096)
      )
        return form(400, 'Please enter your password again.');
      let data = '';
      for await (const chunk of req) data += chunk.toString('ascii');
      const password = new URLSearchParams(data).get('password') || '';
      if (!timingSafeEqual(await hash(password, salt), Buffer.from(digest, 'hex'))) {
        return form(401, 'Incorrect password. Please try again.');
      }
      sessions.delete(id);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, Date.now() + seconds * 1000);
      setSession(token, seconds);
      return redirect('/' + query(req.url));
    }
    // Caddy asks /session before serving any static file. API calls are
    // authenticated directly below and receive JSON if the session expired.
    if (path === '/session' && req.method === 'GET') {
      if (authenticated) {
        res.writeHead(204).end();
        return false;
      }
      const target = req.headers['x-forwarded-uri'];
      if (/^\/(index\.html)?(\?|$)/.test(target)) return redirect('/login' + query(target));
    }
    if (!authenticated) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'session_required' }));
      return false;
    }
    return true;
  };
}

// Read the password from stdin so it never appears in process arguments.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const value = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  console.log('DEMO_PASSWORD_HASH=' + (await passwordHash(value)));
}
