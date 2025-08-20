// canvas-sync/scripts/login.ts
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const CANVAS_BASE_URL = process.env.CANVAS_BASE_URL || 'https://canvas.aut.ac.nz';
const AUTH_STATE      = path.resolve(process.env.AUTH_STATE || './auth/canvas-state.json');
const USER            = process.env.CANVAS_USERNAME || '';
const PASS            = process.env.CANVAS_PASSWORD || '';

if (!USER || !PASS) {
  console.error('Set CANVAS_USERNAME and CANVAS_PASSWORD (in .env or env) for the one-time login.');
  process.exit(1);
}
function ensureDir(p: string) { fs.mkdirSync(p, { recursive: true }); }

async function looksLikeLogin(page: any) {
  const url  = page.url();
  const body = (await page.textContent('body').catch(()=>'')) || '';
  const isLoginUrl = /login|auth|sso|saml|duo|adfs|idp|cas/i.test(url);
  const hasLogin   = /AUT Login|Username|Password|Sign in|Log in/i.test(body);
  const hasInputs  = (await page.$('input[type="password"]')) || (await page.$('input[type="text"], input[name*="user"]'));
  return Boolean(isLoginUrl || hasLogin || hasInputs);
}

async function fillCredentials(page: any, user: string, pass: string) {
  const userSel = ['input[name="j_username"]','input[name="username"]','input[type="text"]','input[id*="user"]'].join(', ');
  const passSel = ['input[name="j_password"]','input[name="password"]','input[type="password"]','input[id*="pass"]'].join(', ');

  await page.waitForSelector(passSel, { timeout: 20000 }).catch(()=>{});
  await page.fill(userSel, user).catch(()=>{});
  await page.fill(passSel, pass).catch(()=>{});
  const btn = await page.$('button[type="submit"], input[type="submit"], button:has-text("Login"), input[value*="Login"], button:has-text("Sign in")');
  if (btn) { await Promise.all([page.waitForLoadState('domcontentloaded'), btn.click()]); }
  else { await page.keyboard.press('Enter'); await page.waitForLoadState('domcontentloaded'); }
}

async function tryDuoPush(page: any) {
  const frame = page.frames().find((f: any) => /duo|duosecurity/i.test(f.url()) || /duo/i.test(f.name() || ''));
  if (!frame) return false;
  const selectors = ['button:has-text("Send")','button:has-text("Push")','button:has-text("Continue")','button[aria-label*="push" i]','[data-testid*="push" i]'];
  for (const sel of selectors) {
    const el = await frame.$(sel).catch(()=>null);
    if (el) { try { await el.click(); return true; } catch {} }
  }
  return false;
}

(async () => {
  const browser = await chromium.launch({ headless: false, slowMo: 50 });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  console.log('Opening Canvas…', CANVAS_BASE_URL);
  await page.goto(CANVAS_BASE_URL, { waitUntil: 'domcontentloaded' });

  if (await looksLikeLogin(page)) {
    console.log('Filling username/password…');
    await fillCredentials(page, USER, PASS);
  }

  for (let i=0; i<2; i++) {
    const duoClicked = await tryDuoPush(page);
    if (duoClicked) console.log('Duo push sent — approve on your phone.');
    try {
      await Promise.race([
        page.waitForSelector('#global_nav_dashboard_link, #DashboardCard_Container', { timeout: 60000 }),
        page.waitForURL(`${CANVAS_BASE_URL}/**`, { timeout: 60000 })
      ]);
      break;
    } catch {
      if (i === 1) {
        console.warn('Still on login. Approve Duo or complete auth, then press Enter here to continue saving state.');
        process.stdin.resume();
        await new Promise<void>(resolve => process.stdin.once('data', () => resolve()));
      }
    }
  }

  fs.mkdirSync(path.dirname(AUTH_STATE), { recursive: true });
  await ctx.storageState({ path: AUTH_STATE });
  console.log('Saved auth state to', AUTH_STATE);

  await browser.close();
  console.log('Login complete. Next: pnpm run sync');
})();
