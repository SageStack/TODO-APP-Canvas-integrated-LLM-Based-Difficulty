import "dotenv/config";
import fs from "fs";
import path from "path";
import { chromium, Page, BrowserContext } from "playwright";
import { GoogleGenerativeAI } from "@google/generative-ai";

const CANVAS_BASE_URL =
  process.env.CANVAS_BASE_URL || "https://canvas.aut.ac.nz";
const AUTH_STATE = path.resolve(
  process.env.AUTH_STATE || "./auth/canvas-state.json"
);
const ASSIGN_JSON = process.env.OUT_JSON || "./canvas_assignments.json";
const LOOKAHEAD_DAYS = Number(process.env.DIFFICULTY_LOOKAHEAD_DAYS || "7");
const DOWNLOAD_DIR = process.env.DOWNLOAD_DIR || "./downloads";
const DEBUG_HTML_DIR = process.env.DEBUG_HTML_DIR || "";
const MIN_ITEMS = Number(process.env.DIFFICULTY_MIN_ITEMS || "2");
const FORCE_ALL = process.env.DIFFICULTY_FORCE_ALL === "1";
const INCLUDE_SUBMITTED = process.env.INCLUDE_SUBMITTED === "1";
const DEBUG = process.env.DEBUG === "1";

function uniq<T>(xs: T[]) {
  return Array.from(new Set(xs));
}
function ensureDir(p: string) {
  fs.mkdirSync(p, { recursive: true });
}

async function makeContext(): Promise<BrowserContext> {
  if (!fs.existsSync(AUTH_STATE)) {
    throw new Error(
      `No auth state found at ${AUTH_STATE}. Run "pnpm run login" once to create it (approve Duo).`
    );
  }
  const browser = await chromium.launch({ headless: true });
  return await browser.newContext({ storageState: AUTH_STATE });
}

async function looksLikeLogin(page: Page) {
  const url = page.url();
  if (/login|auth|sso|saml|adfs|idp|cas|duo/i.test(url)) return true;
  const body = (await page.textContent("body").catch(() => "")) || "";
  return /AUT Login|Username|Password|Sign in|Log in/i.test(body);
}

async function ensureAuthedGoto(page: Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  if (await looksLikeLogin(page)) {
    throw new Error(
      `Redirected to login while visiting ${url}. Run "pnpm run login" to refresh the auth state.`
    );
  }
}

async function discoverPdfLinks(page: Page, url: string): Promise<string[]> {
  await ensureAuthedGoto(page, url);
  try {
    await page.waitForSelector(
      '.user_content, [data-testid*="details"], a[href*="/files/"], [data-download-url]',
      { timeout: 7000 }
    );
  } catch {}

  const userAnchors = await page.$$eval(".user_content a[href]", (els) => {
    const out: string[] = [];
    for (const el of els) {
      const a = el as HTMLAnchorElement;
      const href = a.href;
      if (!href) continue;
      const h = href.toLowerCase();
      if (h.endsWith(".pdf") || h.includes(".pdf?") || h.includes("/files/"))
        out.push(href);
      const api = a.getAttribute("data-api-endpoint");
      if (api && api.includes("/files/")) out.push(api);
      const dl = a.getAttribute("data-download-url");
      if (dl) out.push(dl);
    }
    return Array.from(new Set(out));
  });

  const otherAnchors = await page.$$eval("a[href]", (els) => {
    const out: string[] = [];
    for (const el of els) {
      const a = el as HTMLAnchorElement;
      const href = a.href;
      if (!href) continue;
      const h = href.toLowerCase();
      if (h.endsWith(".pdf") || h.includes(".pdf?") || h.includes("/files/"))
        out.push(href);
      const api = a.getAttribute("data-api-endpoint");
      if (api && api.includes("/files/")) out.push(api);
      const dl = a.getAttribute("data-download-url");
      if (dl) out.push(dl);
    }
    return Array.from(new Set(out));
  });

  const iframeLinks = await page.$$eval("iframe[src]", (els) =>
    els
      .map((f) => (f as HTMLIFrameElement).src)
      .filter(
        (src): src is string =>
          !!src &&
          (src.includes("/files/") || src.toLowerCase().includes(".pdf"))
      )
  );

  const html = await page.content();
  const origin = new URL(url).origin;
  const abs = /https?:\/\/[^"'\s]+\/courses\/(\d+)\/files\/(\d+)[^"'<\s]*/g;
  const rel = /\/courses\/(\d+)\/files\/(\d+)[^"'<\s]*/g;
  const extra: string[] = [];
  for (const re of [abs, rel]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const full = m[0].startsWith("http") ? m[0] : origin + m[0];
      extra.push(full);
    }
  }

  const found = uniq([
    ...userAnchors,
    ...otherAnchors,
    ...iframeLinks,
    ...extra,
  ]);

  const normalized: string[] = [];
  function toDownloadUrl(href: string): string | null {
    try {
      const u = new URL(href, origin);

      let m = u.pathname.match(/\/api\/v1\/files\/(\d+)/);
      if (m) {
        const id = m[1];
        const dl = new URL(`/api/v1/files/${id}`, origin);
        dl.searchParams.set("download", "1");
        return dl.toString();
      }

      m = u.pathname.match(/\/api\/v1\/courses\/(\d+)\/files\/(\d+)/);
      if (m) {
        const id = m[2];
        const dl = new URL(`/api/v1/files/${id}`, origin);
        dl.searchParams.set("download", "1");
        return dl.toString();
      }

      m = u.pathname.match(/\/courses\/(\d+)\/files\/(\d+)/);
      if (m) {
        const id = m[2];
        const dl = new URL(`/api/v1/files/${id}`, origin);
        dl.searchParams.set("download", "1");
        return dl.toString();
      }

      if (/\/files\/download\b/.test(u.pathname)) return null;
      return u.toString();
    } catch {
      return null;
    }
  }

  for (const href of found) {
    const n = toDownloadUrl(href);
    if (n) normalized.push(n);
  }

  if (normalized.length === 0 && DEBUG_HTML_DIR) {
    ensureDir(DEBUG_HTML_DIR);
    const slug = url.replace(/[^a-z0-9]+/gi, "_").slice(0, 120);
    fs.writeFileSync(path.join(DEBUG_HTML_DIR, `${slug}.html`), html, "utf8");
  }

  return uniq(normalized);
}

// --- Helpers for robust PDF download ---
async function getFileMeta(page: Page, fileId: string) {
  const metaUrl = `${CANVAS_BASE_URL}/api/v1/files/${fileId}`;
  const resp = await page.request.get(metaUrl, { maxRedirects: 5 });
  if (!resp.ok()) throw new Error(`file meta ${fileId} -> ${resp.status()}`);
  return await resp.json();
}
function looksPdf(buf: Buffer): boolean {
  if (!buf || buf.length < 5) return false;
  const head = buf.subarray(0, 5).toString("utf8");
  return head.startsWith("%PDF-");
}

async function fetchPdfToDisk(
  page: Page,
  href: string,
  destFolder: string,
  debug = false
): Promise<string | null> {
  try {
    let resp = await page.request.get(href, { maxRedirects: 5 });
    let buf = await resp.body().catch(() => Buffer.alloc(0));
    let ctype = (resp.headers()["content-type"] || "").toLowerCase();
    let filename: string | null = null;
    const cd = resp.headers()["content-disposition"] || "";
    const m = cd.match(/filename\*?=([^;]+)/i);
    if (m)
      filename = decodeURIComponent(
        m[1].replace(/^UTF-8''/i, "").replace(/["']/g, "")
      );
    if (!filename) {
      try {
        const u = new URL(href);
        filename = decodeURIComponent(
          u.pathname.split("/").pop() || "file.pdf"
        );
      } catch {
        filename = "file.pdf";
      }
    }
    if (!filename.toLowerCase().endsWith(".pdf")) filename += ".pdf";

    const idMatch = href.match(/\/files\/(\d+)/);
    const id = idMatch ? idMatch[1] : null;
    const looksBad = !(resp.ok() && (ctype.includes("pdf") || looksPdf(buf)));
    if (looksBad && id) {
      try {
        const meta: any = await getFileMeta(page, id);
        const url = meta?.url || meta?.public_url || meta?.preview_url;
        if (meta?.filename) filename = meta.filename;
        if (url) {
          if (debug) console.log("  ↪ using meta.url for", id);
          resp = await page.request.get(url, { maxRedirects: 5 });
          buf = await resp.body().catch(() => Buffer.alloc(0));
          ctype = (resp.headers()["content-type"] || "").toLowerCase();
          const cd2 = resp.headers()["content-disposition"] || "";
          const m2 = cd2.match(/filename\*?=([^;]+)/i);
          if (m2)
            filename = decodeURIComponent(
              m2[1].replace(/^UTF-8''/i, "").replace(/["']/g, "")
            );
        }
      } catch (e) {
        if (debug) console.log("  ! meta fetch failed", e);
      }
    }

    if (!(looksPdf(buf) || ctype.includes("pdf"))) {
      if (debug)
        console.log(
          "  ! not a PDF payload",
          href,
          "ctype=",
          ctype,
          "size=",
          buf.length
        );
      return null;
    }

    const out = path.join(destFolder, filename || "file.pdf");
    fs.writeFileSync(out, buf);
    return out;
  } catch (e) {
    if (debug) console.log("  ! fetch error", href, e);
    return null;
  }
}

async function downloadPdfs(
  page: Page,
  url: string,
  destFolder: string,
  debug = false
): Promise<string[]> {
  const links = await discoverPdfLinks(page, url);
  const seen = new Set<string>();
  const deduped = links.filter((href) => {
    const m = href.match(/\/files\/(\d+)/);
    const key = m ? m[1] : href;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const saved: string[] = [];
  for (const href of deduped) {
    const out = await fetchPdfToDisk(page, href, destFolder, debug);
    if (out) saved.push(out);
  }
  if (debug) {
    console.log("  Links found:", links.length, "Saved PDFs:", saved.length);
    for (const p of saved) console.log("   -", p);
  }
  return saved;
}

type Assignment = {
  course: string;
  course_id: number;
  id: number;
  name: string;
  due_at: string | null;
  html_url: string;
  points: number | null;
  published: boolean;
  submission?: any;
  difficulty?: number;
  llm?: {
    why?: string;
    skills?: string[];
    time_hours_estimate?: number;
    risk_pages?: { file: string; pages: number[] }[];
  };
};

function pickCandidates(items: Assignment[]) {
  if (DEBUG) console.log("Total items loaded:", items.length);
  const now = Date.now();
  const withDueFuture = items
    .filter((a) => {
      if (FORCE_ALL) return true;
      const due = a.due_at ? Date.parse(a.due_at) : NaN;
      if (!Number.isFinite(due)) return false;
      if (!INCLUDE_SUBMITTED && a.submission?.submitted_at) return false;
      return due > now;
    })
    .sort((a, b) =>
      a.due_at && b.due_at ? Date.parse(a.due_at) - Date.parse(b.due_at) : 0
    );

  if (withDueFuture.length) {
    if (FORCE_ALL) return withDueFuture;
    const end = now + LOOKAHEAD_DAYS * 86_400_000;
    let windowed = withDueFuture.filter(
      (a) => a.due_at && Date.parse(a.due_at) <= end
    );
    if (windowed.length < MIN_ITEMS)
      windowed = withDueFuture.slice(
        0,
        Math.min(MIN_ITEMS, withDueFuture.length)
      );
    if (DEBUG) {
      console.log(
        `Candidates (future due): ${windowed.length} (within ${LOOKAHEAD_DAYS}d from now)`
      );
      windowed.forEach((w) => console.log("  ->", w.name, w.due_at));
    }
    return windowed;
  }

  const undated = items.filter((a) => !a.due_at && a.published);
  if (undated.length) {
    const take = undated.slice(0, Math.min(MIN_ITEMS, undated.length));
    if (DEBUG) {
      console.log(
        `Fallback to undated items: taking ${take.length}/${undated.length}`
      );
      take.forEach((w) => console.log("  ->", w.name, "(no due date)"));
    }
    return take;
  }

  if (DEBUG)
    console.log("No assignments matched filters (due in future or undated).");
  return [];
}

async function extractText(buf: Buffer): Promise<string> {
  try {
    const { default: pdf } = await import("pdf-parse");
    const res = await (pdf as any)(buf);
    if (res?.text) return String(res.text);
  } catch {}
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const { getDocument } = pdfjs as any;
    const doc = await getDocument({ data: new Uint8Array(buf) }).promise;
    let out = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      out += content.items.map((it: any) => it.str).join(" ") + "\n";
    }
    return out;
  } catch {}
  return "";
}

function geminiClient() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Set GEMINI_API_KEY");
  const client = new GoogleGenerativeAI(key);
  const modelName = process.env.GEMINI_MODEL || "gemini-1.5-pro";
  return { model: client.getGenerativeModel({ model: modelName }) };
}

// --- Robust JSON extractor for code-fenced / prefixed responses ---
function extractJsonObject(maybeJson: string): any {
  if (!maybeJson) throw new Error("empty");
  let s = maybeJson.trim();

  // Strip ```json ... ``` or ``` ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  // Heuristic: slice to first full JSON object
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) s = s.slice(start, end + 1);

  return JSON.parse(s);
}

async function scoreWithGemini(texts: string[]) {
  const { model } = geminiClient();

  const system = `You are scoring the difficulty of a university assignment based ONLY on the provided PDFs or page text.\nReturn STRICT JSON (no markdown, no commentary):\n{"difficulty":1|2|3|4|5,"why":"1-3 sentences","skills":["..."],"time_hours_estimate":number,"risk_pages":[{"file":"name.pdf","pages":[2,3]}]}\nIf unsure, make your best estimate.`;

  const joined = texts.slice(0, 5).join("\n\n---\n\n");

  const result = await model.generateContent({
    contents: [
      {
        role: "user",
        parts: [{ text: system }, { text: joined }],
      },
    ],
  });

  const raw = result.response.text();
  try {
    const parsed = extractJsonObject(raw);
    // Guardrails
    const diffNum = Number(parsed.difficulty ?? 3);
    parsed.difficulty = Math.max(
      1,
      Math.min(5, Number.isFinite(diffNum) ? diffNum : 3)
    );
    if (!Array.isArray(parsed.skills)) parsed.skills = [];
    if (typeof parsed.time_hours_estimate !== "number")
      parsed.time_hours_estimate = 2;
    return parsed;
  } catch (e) {
    if (DEBUG)
      console.log("  ! JSON parse failed:", e, "\n  Raw:", raw?.slice(0, 400));
    return {
      difficulty: 3,
      why: raw?.slice(0, 500) || "fallback",
      skills: [],
      time_hours_estimate: 2,
    };
  }
}

// --- HTML fallback when no PDFs are present ---
async function fetchAssignmentHtml(page: Page, url: string): Promise<string> {
  await ensureAuthedGoto(page, url);
  try {
    await page.waitForSelector(".user_content, [data-testid*='details']", {
      timeout: 7000,
    });
  } catch {}

  // Prefer innerText so we get human-readable content.
  const text = (await page
    .$eval("body", (el) => (el as HTMLElement).innerText)
    .catch(() => "")) as string;
  return text || "";
}

async function main() {
  ensureDir(DOWNLOAD_DIR);
  if (DEBUG_HTML_DIR) ensureDir(DEBUG_HTML_DIR);
  const raw = fs.readFileSync(ASSIGN_JSON, "utf8");
  const items: Assignment[] = JSON.parse(raw);
  const candidates = pickCandidates(items);
  if (candidates.length === 0) {
    console.log("No assignments to score within window.");
    return;
  }

  const ctx = await makeContext();
  const page = await ctx.newPage();

  for (const a of candidates) {
    const folder = path.join(DOWNLOAD_DIR, String(a.course_id), String(a.id));
    ensureDir(folder);
    console.log("Scoring", a.name);

    const pdfs = await downloadPdfs(page, a.html_url, folder, true);
    let texts: string[] = [];

    if (pdfs.length) {
      for (const f of pdfs) {
        try {
          const buf = fs.readFileSync(f);
          const text = await extractText(buf);
          if (text && text.trim())
            texts.push("# " + path.basename(f) + "\n" + text);
        } catch {
          if (DEBUG) console.warn("  parse fail", f);
        }
      }
    }

    // If no PDFs or no text extracted, fall back to page HTML text
    if (!texts.length) {
      const htmlText = await fetchAssignmentHtml(page, a.html_url);
      if (htmlText.trim()) texts = ["# assignment.html\n" + htmlText];
    }

    if (!texts.length) {
      if (DEBUG) console.log("  No PDFs or HTML text found; skipping.");
      continue;
    }

    const scored = await scoreWithGemini(texts);
    if (DEBUG && scored?.difficulty === 3) {
      console.log(
        "  (note) difficulty=3 may be default/fallback; why=",
        (scored as any)?.why?.slice?.(0, 120)
      );
    }
    a.difficulty = scored.difficulty ?? 3;
    a.llm = scored;
  }

  fs.writeFileSync(ASSIGN_JSON, JSON.stringify(items, null, 2));
  await ctx.close();
  console.log("Done. Updated", ASSIGN_JSON);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
