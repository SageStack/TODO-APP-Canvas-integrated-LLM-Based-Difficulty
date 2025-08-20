'use client';
import React, { useEffect, useMemo, useState } from 'react';

type Assignment = {
  course: string; course_id: number; id: number; name: string;
  due_at: string | null; html_url: string; points: number | null; published: boolean;
  submission?: any; difficulty?: number;
  llm?: { why?: string; skills?: string[]; time_hours_estimate?: number; risk_pages?: {file:string; pages:number[]}[] };
};

export default function Page(){
  const [items, setItems] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(false);
  const [sortByDiff, setSortByDiff] = useState(true);
  const [modal, setModal] = useState<Assignment|null>(null);

  async function refresh(){
    setLoading(true);
    const res = await fetch('/api/import/canvas', { method: 'POST' });
    const data = await res.json();
    setItems(data);
    setLoading(false);
  }

  async function score(){
    setLoading(true);
    const res = await fetch('/api/score', { method: 'POST' });
    const data = await res.json();
    setItems(data);
    setLoading(false);
  }

  useEffect(()=>{ (async () => {
    const res = await fetch('/api/import/canvas', { method: 'GET' });
    const data = await res.json();
    setItems(data);
  })(); }, []);

  const display = useMemo(()=>{
    const copy = [...items];
    if (sortByDiff) {
      copy.sort((a,b)=> (b.difficulty||0) - (a.difficulty||0));
    } else {
      copy.sort((a,b)=> (new Date(a.due_at||'2999-01-01').getTime()) - (new Date(b.due_at||'2999-01-01').getTime()));
    }
    return copy;
  }, [items, sortByDiff]);

  const chip = (d?: number) => <span className={`chip d${d||0}`}>Difficulty {d ?? '—'}</span>;

  return (
    <div className="container">
      <div className="header">
        <h1>My To-Do — Canvas</h1>
        <div style={{display:'flex', gap:8}}>
          <button className="btn secondary" onClick={()=>setSortByDiff(s=>!s)}>
            Sort: {sortByDiff ? 'Difficulty' : 'Due date'}
          </button>
          <button className="btn" onClick={refresh} disabled={loading}>{loading?'Updating…':'Update'}</button>
          <button className="btn" onClick={score} disabled={loading}>{loading?'Scoring…':'Get Difficulty'}</button>
        </div>
      </div>

      <table className="table">
        <thead><tr><th>Course</th><th>Assignment</th><th>Due</th><th>Difficulty</th></tr></thead>
        <tbody>
          {display.map(a=> (
            <tr key={a.id} onClick={()=>setModal(a)} style={{cursor:'pointer'}}>
              <td>{a.course}</td>
              <td><a href={a.html_url} target="_blank" rel="noreferrer">{a.name}</a></td>
              <td>{a.due_at ? new Date(a.due_at).toLocaleString() : '—'}</td>
              <td>{chip(a.difficulty)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {modal && (
        <div className="modal-backdrop" onClick={()=>setModal(null)}>
          <div className="modal" onClick={(e)=>e.stopPropagation()}>
            <h3>{modal.name}</h3>
            <p><b>Course:</b> {modal.course}</p>
            <p><b>Due:</b> {modal.due_at ? new Date(modal.due_at).toLocaleString() : '—'}</p>
            <p>{chip(modal.difficulty)}</p>
            {modal.llm && (
              <div>
                <h4>Details</h4>
                <p><b>Rationale:</b> {modal.llm.why}</p>
                {modal.llm.skills?.length ? <p><b>Skills:</b> {modal.llm.skills.join(', ')}</p> : null}
                {typeof modal.llm.time_hours_estimate==='number' ? <p><b>Est. time (h):</b> {modal.llm.time_hours_estimate}</p> : null}
                {modal.llm.risk_pages?.length ? (
                  <div>
                    <b>Risky pages:</b>
                    <ul>{modal.llm.risk_pages.map((r,i)=><li key={i}>{r.file}: {r.pages.join(', ')}</li>)}</ul>
                  </div>
                ) : null}
              </div>
            )}
            <div style={{marginTop:12}}><button className="btn secondary" onClick={()=>setModal(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
