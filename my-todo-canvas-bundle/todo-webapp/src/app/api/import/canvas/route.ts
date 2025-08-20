// GET returns current JSON; POST runs sync then returns
import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import { exec } from 'child_process';
import 'dotenv/config';

function syncDir(){ return process.env.CANVAS_SYNC_DIR ? path.resolve(process.env.CANVAS_SYNC_DIR) : path.resolve(process.cwd(), '..', 'canvas-sync'); }
function jsonPath(){ return path.join(syncDir(), 'canvas_assignments.json'); }

export async function GET(){
  try{
    const data = JSON.parse(fs.readFileSync(jsonPath(),'utf8'));
    return NextResponse.json(data);
  }catch{
    return NextResponse.json([], { status: 200 });
  }
}

export async function POST(){
  const cwd = syncDir();
  const cmd = process.platform === 'win32' ? 'npm run sync' : 'pnpm run sync || npm run sync';
  const out = await new Promise((resolve) => exec(cmd, { cwd }, (_e, stdout, _stderr)=> resolve(stdout)));
  try{
    const data = JSON.parse(fs.readFileSync(jsonPath(),'utf8'));
    return NextResponse.json(data);
  }catch{
    return NextResponse.json({ ok: false, log: out }, { status: 500 });
  }
}
