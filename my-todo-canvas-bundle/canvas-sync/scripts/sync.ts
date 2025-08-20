// canvas-sync/scripts/sync.ts
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const CANVAS_BASE_URL = process.env.CANVAS_BASE_URL || 'https://canvas.aut.ac.nz';
const AUTH_STATE      = path.resolve(process.env.AUTH_STATE || './auth/canvas-state.json');
const OUT_JSON        = process.env.OUT_JSON || './canvas_assignments.json';

type Assignment = {
  course: string; course_id: number; id: number; name: string;
  due_at: string | null; html_url: string; points: number | null; published: boolean;
  submission?: any;
};

async function main(){
  if (!fs.existsSync(AUTH_STATE)) throw new Error(`No auth state at ${AUTH_STATE}. Run "pnpm run login" first.`);
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ storageState: AUTH_STATE });
  const req = ctx.request;

  const coursesUrl = `${CANVAS_BASE_URL}/api/v1/users/self/favorites/courses?include[]=term&per_page=100`;
  let courses = await (await req.get(coursesUrl)).json().catch(()=>[] as any[]);
  if (!Array.isArray(courses) || courses.length===0) {
    const allCoursesUrl = `${CANVAS_BASE_URL}/api/v1/courses?enrollment_state=active&per_page=100`;
    courses = await (await req.get(allCoursesUrl)).json().catch(()=>[] as any[]);
  }

  const all: Assignment[] = [];
  for (const c of courses) {
    if (!c || !c.id || !c.name) continue;
    const courseId = c.id;
    let pageUrl = `${CANVAS_BASE_URL}/api/v1/courses/${courseId}/assignments?per_page=100`;
    for (let guard=0; guard<10 && pageUrl; guard++) {
      const resp = await req.get(pageUrl);
      if (!resp.ok()) break;
      const items = await resp.json();
      if (Array.isArray(items)) {
        for (const a of items) {
          all.push({
            course: c.name,
            course_id: courseId,
            id: a.id,
            name: a.name,
            due_at: a.due_at || null,
            html_url: a.html_url,
            points: a.points_possible ?? null,
            published: !!a.published,
            submission: a.has_submitted_submissions ? { submitted_at: a?.submission?.submitted_at ?? null } : null
          });
        }
      }
      const link = (resp.headers()['link'] || resp.headers().get?.('link')) as string | undefined;
      const next = link ? (link.split(',').map(s=>s.trim()).find(s=>/rel="next"/.test(s)) || '').match(/<([^>]+)>/) : null;
      pageUrl = next && next[1] ? next[1] : '';
    }
  }

  all.sort((a,b)=>{
    const da = a.due_at ? Date.parse(a.due_at) : Infinity;
    const db = b.due_at ? Date.parse(b.due_at) : Infinity;
    return da - db;
  });

  fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 2));
  console.log('Wrote', all.length, 'assignments to', OUT_JSON);
  await ctx.close();
  await browser.close();
}

main().catch(e=>{ console.error(e); process.exit(1); });
