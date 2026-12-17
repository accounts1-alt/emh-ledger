import { useEffect, useRef, useState } from 'react';
import { Modal, useToast, Loading, ErrorBox } from './ui';
import {
  ensureCase, updateCase, listFiles, uploadFile, removeFile, signedUrl,
  type Case, type CaseDesc, type CaseFile, type Amended, type Status,
} from '../lib/discrepancies';
import { today } from '../lib/format';

const STATUS_LABEL: Record<Status, string> = { open: 'Still to sort out', ok: 'Ticked off as OK', watching: 'Watching for your Semtek change', done: 'Sorted', reappeared: 'Came back — needs another look' };
const STATUS_CLASS: Record<Status, string> = { open: 'short', ok: 'ok', watching: 'pending', done: 'ok', reappeared: 'over' };
const AMEND_LABEL: Record<Amended, string> = { amount: 'the amount', method: 'the payment method', deleted: 'deleted the line', added: 'added the missing line' };

/** The panel for working a single discrepancy: tick off, note, attach, or say you amended Semtek. */
export function SortOut({ desc, onClose, onChanged }: { desc: CaseDesc; onClose: () => void; onChanged?: () => void }) {
  const toast = useToast();
  const [c, setC] = useState<Case | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<CaseFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [amending, setAmending] = useState(false);
  const [what, setWhat] = useState<Amended>(desc.line_id ? 'amount' : (desc.kind === 'day' ? 'amount' : 'added'));
  const [detail, setDetail] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    ensureCase(desc).then(async k => {
      if (!live) return;
      setC(k); setNote(k.note ?? '');
      setFiles(await listFiles(k.id).catch(() => []));
    }).catch(e => setErr(String((e as Error).message)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desc.ref_key]);

  const refreshFiles = async (id: string) => setFiles(await listFiles(id).catch(() => []));

  const save = async (patch: Partial<Case>, msg: string) => {
    if (!c) return;
    setBusy(true); setErr(null);
    try { const next = await updateCase(c.id, { note: note.trim() || null, ...patch }); setC(next); onChanged?.(); toast(msg); }
    catch (e) { setErr(String((e as Error).message)); }
    finally { setBusy(false); }
  };

  const tickOk = () => save({ status: 'ok', resolved_at: new Date().toISOString(), expect: null, watch_since: null }, 'Ticked off as OK.');
  const reopen = () => save({ status: 'open', resolved_at: null, expect: null, watch_since: null }, 'Reopened.');
  const saveWatch = () => save({
    status: 'watching', watch_since: today(), resolved_at: null,
    expect: { what, detail: detail.trim() || undefined, line_id: desc.line_id, baseline: desc.baseline },
  }, 'Saved — I’ll watch for it on the next sync.');

  const onUpload = async (list: FileList | null) => {
    if (!c || !list?.length) return;
    setBusy(true); setErr(null);
    try { for (const f of Array.from(list)) await uploadFile(c.id, f); await refreshFiles(c.id); onChanged?.(); toast('Attached.'); }
    catch (e) { setErr(String((e as Error).message)); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const view = async (f: CaseFile) => { try { window.open(await signedUrl(f.path), '_blank', 'noopener'); } catch (e) { toast(String((e as Error).message), 'err'); } };
  const drop = async (f: CaseFile) => { if (!confirm(`Remove ${f.name}?`)) return; try { await removeFile(f); if (c) await refreshFiles(c.id); } catch (e) { toast(String((e as Error).message), 'err'); } };

  return (
    <Modal title="Sort out" onClose={onClose} wide>
      {!c ? (err ? <ErrorBox error={err} /> : <Loading />) : (
        <div className="stack">
          <div className="row between wrap-row">
            <div><strong>{c.title}</strong></div>
            <span className={`chip ${STATUS_CLASS[c.status]}`}>{STATUS_LABEL[c.status]}</span>
          </div>
          {c.status === 'watching' && c.expect && <p className="small muted">You said you {AMEND_LABEL[c.expect.what]} in Semtek{c.watch_since ? `, noted ${c.watch_since}` : ''}. The nightly sync will tick this off once the change comes through.</p>}

          <label className="field"><span>Note</span>
            <textarea id="so-note" rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="What happened / what you did" /></label>

          <div className="stack">
            <span className="small muted">Attachments</span>
            {files.length > 0 && <ul className="files">{files.map(f => (
              <li key={f.id} className="row between"><button className="linklike" onClick={() => view(f)}>{f.name}</button><button className="ghost small" onClick={() => drop(f)}>remove</button></li>
            ))}</ul>}
            <input ref={fileRef} type="file" multiple onChange={e => onUpload(e.target.files)} disabled={busy} />
          </div>

          {amending ? (
            <div className="card soft stack">
              <strong className="small">What did you change in Semtek?</strong>
              <div className="stack">
                {(['amount', 'method', 'deleted', 'added'] as Amended[]).map(a => (
                  <label key={a} className="row check"><input type="radio" name="amend" checked={what === a} onChange={() => setWhat(a)} /> <span>I changed {AMEND_LABEL[a]}</span></label>
                ))}
              </div>
              <label className="field"><span>Detail (optional)</span><input id="so-detail" value={detail} onChange={e => setDetail(e.target.value)} placeholder="e.g. was rung up as cash, changed to card" /></label>
              <div className="row end">
                <button className="ghost" onClick={() => setAmending(false)} disabled={busy}>Cancel</button>
                <button className="primary" onClick={saveWatch} disabled={busy}>Save &amp; watch</button>
              </div>
            </div>
          ) : (
            <div className="row end wrap-row">
              <button className="ghost" onClick={() => save({}, 'Saved.')} disabled={busy}>Save note{files.length ? ' & files' : ''}</button>
              {c.status !== 'ok' && <button className="ghost" onClick={tickOk} disabled={busy}>Tick off as OK</button>}
              <button className="ghost" onClick={() => setAmending(true)} disabled={busy}>I’ve amended it in Semtek…</button>
              {c.status !== 'open' && <button className="ghost" onClick={reopen} disabled={busy}>Reopen</button>}
            </div>
          )}
          {err && <ErrorBox error={err} />}
        </div>
      )}
    </Modal>
  );
}

/** Hold one Sort-out modal for a page: call open(desc) to raise it, render dialog. */
export function useSortOut(onChanged?: () => void) {
  const [desc, setDesc] = useState<CaseDesc | null>(null);
  const open = (d: CaseDesc) => setDesc(d);
  const dialog = desc && <SortOut desc={desc} onClose={() => setDesc(null)} onChanged={onChanged} />;
  return { open, dialog };
}

/** A small chip + button shown next to a discrepancy. */
export function SortOutButton({ status, onClick }: { status: Status | undefined; onClick: () => void }) {
  return (
    <button className={`ghost small ${status && status !== 'open' ? 'on' : ''}`} onClick={onClick}>
      {status === 'ok' ? 'OK ✓' : status === 'watching' ? 'Watching' : status === 'done' ? 'Sorted ✓' : status === 'reappeared' ? 'Came back' : 'Sort out'}
    </button>
  );
}
