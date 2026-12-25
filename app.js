/* QithLab RM: tampilan dan alur kerja. Aturan pemeriksaan ada di rules.js.
 *
 * Privasi: file ini tidak memakai fetch, XHR, WebSocket, atau beacon, dan CSP di index.html
 * membuat browser menolaknya sekalipun ada yang menambahkan. Semua library ada di folder vendor/.
 *
 * Satu pasien = satu objek `rec` (lihat newRecord). Semua yang melekat pada pasien (halaman, TTD,
 * catatan, rotasi, koreksi manual) disimpan di situ, supaya tidak terbawa ke pasien berikutnya.
 */
(() => {
  'use strict';

  const { RM_DOC_TYPES, RM_DOC_MAP, RM_PACKAGES, cleanVal, escapeHtmlSafe: esc, classifyPageText, segmentRawTextToPages,
    extractQuickPatientInfo, computeKlcmTimeliness, evaluatePagesByBerkas, computeDocSummary, formatPageRange, scoreOf } = RM;

  const $ = (id) => document.getElementById(id);
  const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
  const icon = (n) => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const shortName = (id) => (RM_DOC_MAP[id] || {}).shortName || 'Lainnya';
  const colorOf = (id) => (RM_DOC_MAP[id] || {}).color || '#c5cadb';
  const setText = (id, s) => { $(id).textContent = s; };
  const press = (el, v) => el.setAttribute('aria-pressed', String(!!v));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  };
  const today = () => {
    const d = new Date(); // tanggal lokal, bukan UTC (di WIB, UTC masih "kemarin" sampai jam 07.00)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  // ---------- Keadaan aplikasi ----------
  let cur = null;      // rekam medis yang sedang dibuka
  let batch = [];      // semua rekam medis pada mode cek massal
  let pdf = null;      // dokumen PDF milik `cur` (hanya satu yang terbuka pada satu waktu)
  let session = 0;     // naik setiap ganti pasien/bersihkan; pekerjaan async lama berhenti sendiri
  let textDirty = false;
  let customRules = [];
  const view = { filter: 'all', focus: null, issuesFirst: false, hideDone: false, previewIssues: false, split: false, splitPage: 1, zoomPage: 1, zoomDoc: null, ttdDoc: null };

  const newRecord = (o) => ({ fileName: 'Teks manual', file: null, text: '', pages: [], numPages: 0, isScan: false, sigMap: {}, evaluations: [], anomalies: [],
    score: scoreOf([]), info: {}, klpcm: null, note: '', manual: {}, required: {}, rotations: {}, checkedDone: false, failed: null, ...o });
  const pkgKey = () => $('rmFormType').value;

  // ---------- Notifikasi ----------
  function toast(msg, type) {
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    const host = document.querySelector('dialog[open]') || document.body;
    host.appendChild($('rmToastHost')); // di dalam dialog, supaya tidak tertutup
    $('rmToastHost').appendChild(el);
    setTimeout(() => el.remove(), type === 'error' ? 6000 : 3200);
  }

  // ---------- Pemuat library lokal (baru dimuat saat dibutuhkan) ----------
  const scripts = {};
  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => { s.remove(); ok(); };
        s.onerror = () => { delete scripts[src]; s.remove(); fail(new Error(`File ${src} tidak ditemukan. Pastikan folder vendor ikut diunggah.`)); };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }
  const blobUrls = {};
  // Worker dibuat dari blob supaya mewarisi kunci CSP halaman, dan tetap jalan saat dibuka sebagai file://
  async function workerUrl(name, parts) { // parts: [[file, nama variabel berisi kodenya], ...]
    if (!blobUrls[name]) {
      const code = [];
      for (const [src, key] of parts) { await loadScript(src); code.push(self[key], '\n;'); delete self[key]; }
      blobUrls[name] = URL.createObjectURL(new Blob(code, { type: 'text/javascript' }));
    }
    return blobUrls[name];
  }

  // ---------- Mesin PDF: selalu di worker terpisah, jadi tampilan tidak membeku ----------
  let pdfPort = null;
  let pdfWorker = null;
  async function pdfEngine() {
    await loadScript('./vendor/pdf.min.js');
    const url = await workerUrl('pdf', [['./vendor/pdf.worker.src.js', '__PDF_WORKER_SRC']]);
    if (!pdfWorker) {
      pdfPort = new Worker(url);
      pdfWorker = new pdfjsLib.PDFWorker({ port: pdfPort });
    }
    return pdfWorker;
  }
  async function openPdf(file) {
    const [worker, data] = await Promise.all([pdfEngine(), file.arrayBuffer()]);
    // isEvalSupported:false menutup celah PDF berbahaya (CVE-2024-4367) pada pdf.js 3.x
    return pdfjsLib.getDocument({ data, worker, isEvalSupported: false }).promise;
  }
  const closePdf = (doc) => { if (doc) doc.loadingTask.destroy().catch(() => {}); };
  const pdfError = (err) => (err && err.name === 'PasswordException' ? 'PDF dikunci password. Buka kuncinya dulu, lalu coba lagi.'
    : err && err.name === 'InvalidPDFException' ? 'File ini rusak atau bukan PDF.' : (err && err.message) || 'format tidak didukung');

  async function renderPage(doc, pageNum, { scale, width, rotate = 0, read = false }) {
    const page = await doc.getPage(pageNum);
    const rotation = (page.rotate + rotate) % 360;
    const s = scale || width / page.getViewport({ scale: 1, rotation }).width;
    const viewport = page.getViewport({ scale: s, rotation });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', read ? { willReadFrequently: true } : undefined);
    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup(); // lepas gambar scan yang sudah dibongkar (belasan MB per halaman)
    return { canvas, page, viewport };
  }
  // Gambar di belakang layar lalu tempel; hasil yang sudah kedaluwarsa dibuang.
  async function paint(target, pageNum, opts) {
    const job = (target._job = {});
    const { canvas } = await renderPage(pdf, pageNum, opts);
    if (target._job !== job) return false;
    target.width = canvas.width;
    target.height = canvas.height;
    target.getContext('2d').drawImage(canvas, 0, 0);
    canvas.width = 0;
    return true;
  }
  const blank = (canvas) => { canvas._job = null; canvas.width = canvas.height = 1; };

  async function readPages(doc, tick, alive) {
    const pages = [];
    let chars = 0;
    let prev = null;
    for (let p = 1; p <= doc.numPages; p++) {
      if (!alive()) return null;
      tick(p, doc.numPages);
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const rows = [];
      for (const item of tc.items) {
        const str = (item.str || '').trim();
        if (!str) continue;
        const y = Math.round(item.transform[5] / 4) * 4;
        let row = rows.find((r) => Math.abs(r.y - y) <= 5);
        if (!row) rows.push((row = { y, items: [] }));
        row.items.push({ x: item.transform[4], str });
      }
      page.cleanup();
      rows.sort((a, b) => b.y - a.y);
      const text = rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ')).join('\n');
      chars += text.replace(/\s+/g, '').length;
      prev = classifyPageText(text, prev);
      pages.push({ pageNum: p, text, docType: prev });
    }
    return { pages, chars };
  }
  const joinText = (pages) => pages.map((p) => `--- HALAMAN ${p.pageNum}: ${((RM_DOC_MAP[p.docType] || {}).name || 'Halaman lainnya').toUpperCase()} ---\n${p.text}`).join('\n\n');

  // ---------- Cek goresan TTD ----------
  const INK_SCALE = 1.5; // skala acuan ambang tinta
  function measureInk(canvas, x, y, w, h) {
    const sx = Math.max(0, Math.min(canvas.width - 20, Math.round(x)));
    const sy = Math.max(0, Math.min(canvas.height - 20, Math.round(y)));
    const sw = Math.max(20, Math.min(canvas.width - sx, Math.round(w)));
    const sh = Math.max(20, Math.min(canvas.height - sy, Math.round(h)));
    const crop = document.createElement('canvas');
    crop.width = sw;
    crop.height = sh;
    const ctx = crop.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    const img = ctx.getImageData(0, 0, sw, sh).data;
    const padX = Math.floor(sw * 0.1);
    const padY = Math.floor(sh * 0.1);
    const iw = Math.max(1, sw - padX * 2);
    const ih = Math.max(1, sh - padY * 2);
    const mask = new Uint8Array(iw * ih);
    const rows = new Uint16Array(ih);
    const cols = new Uint16Array(iw);
    for (let ry = 0; ry < ih; ry++) {
      for (let rx = 0; rx < iw; rx++) {
        const i = ((ry + padY) * sw + (rx + padX)) * 4;
        const r = img[i], g = img[i + 1], b = img[i + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (luma < 145 || (b - r > 18 && luma < 205)) { mask[ry * iw + rx] = 1; rows[ry]++; cols[rx]++; }
      }
    }
    let ink = 0;
    const cells = new Set();
    for (let ry = 0; ry < ih; ry++) {
      if (rows[ry] > iw * 0.72) continue; // garis tabel mendatar
      for (let rx = 0; rx < iw; rx++) {
        if (cols[rx] > ih * 0.72) continue; // garis tabel tegak
        if (mask[ry * iw + rx]) { ink++; cells.add((ry >> 3) * 4096 + (rx >> 3)); }
      }
    }
    const inkRatio = ink / (iw * ih);
    const inkSpread = cells.size;
    const visualStatus = inkRatio >= 0.012 && inkSpread >= 6 ? 'ink_found' : inkRatio >= 0.007 && inkSpread >= 4 ? 'ink_borderline' : 'ink_empty';
    return { inkRatio, inkSpread, visualStatus, cropDataUrl: crop.toDataURL('image/png') };
  }

  async function inspectSignature(doc, pageNum) {
    const { canvas, page, viewport } = await renderPage(doc, pageNum, { scale: INK_SCALE, read: true });
    const tc = await page.getTextContent();
    let anchor = null;
    for (const item of tc.items) {
      const str = (item.str || '').trim();
      if (!str) continue;
      if (/(tanda\s*tangan|ttd|dpjp|dokter\s*penanggung|dokter\s*pemeriksa|mengetahui|paraf|pengesahan|perawat|petugas)/i.test(str)) {
        anchor = { label: true, str, x: item.transform[4], y: item.transform[5], w: item.width || 90 };
      } else if (!anchor && /\b(?:drg?\.?|Ns\.?)\s+[A-Z]/i.test(str)) {
        anchor = { label: false, str, x: item.transform[4], y: item.transform[5], w: item.width || 110 };
      }
    }
    const spots = [];
    if (anchor) {
      const [cx, cy] = viewport.convertToViewportPoint(anchor.x, anchor.y);
      const w = Math.min(260, Math.max(170, anchor.w * INK_SCALE * 1.4));
      const name = anchor.str.slice(0, 26);
      if (!anchor.label) spots.push([cx - 25, cy - 104, w, 92, `di atas "${name}"`]);
      else spots.push([cx - 15, cy + 8, w, 92, `di bawah "${name}"`], [cx + anchor.w * INK_SCALE + 8, cy - 32, 185, 74, `di samping "${name}"`]);
    } else {
      spots.push([canvas.width * 0.52, canvas.height * 0.78, canvas.width * 0.42, canvas.height * 0.16, 'kanan bawah halaman']);
    }
    let best = null;
    for (const [x, y, w, h, hint] of spots) {
      const m = measureInk(canvas, x, y, w, h);
      if (!best || m.inkRatio > best.inkRatio) best = { ...m, pageNum, hint };
    }
    canvas.width = 0;
    return best;
  }
  async function inspectAllSignatures(doc, pages, tick, alive) {
    const last = {};
    pages.forEach((p) => { if ((RM_DOC_MAP[p.docType] || {}).needsTtd) last[p.docType] = p.pageNum; });
    const map = {};
    const todo = Object.entries(last);
    for (let i = 0; i < todo.length; i++) {
      if (!alive()) return null;
      tick(i + 1, todo.length);
      try { map[todo[i][0]] = await inspectSignature(doc, todo[i][1]); } catch (_) {}
    }
    return map;
  }

  // ---------- Evaluasi ----------
  function evaluate(rec) {
    if (rec.failed) return;
    const ev = evaluatePagesByBerkas(rec.pages, pkgKey(), rec.sigMap, rec.required, customRules, rec.manual);
    rec.evaluations = ev.evaluations;
    rec.anomalies = ev.anomalies;
    rec.info = extractQuickPatientInfo(rec.pages);
    rec.klpcm = computeKlcmTimeliness(rec.pages, pkgKey());
    rec.score = scoreOf(rec.evaluations);
  }
  function reevaluate() { // paket layanan atau item kustom berubah: berlaku untuk semua pasien di batch
    (batch.length ? batch : cur ? [cur] : []).forEach(evaluate);
    if (cur) renderAll();
  }

  // ---------- Membuka file ----------
  const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const isText = (f) => /^text\//.test(f.type) || /\.(txt|csv|json)$/i.test(f.name);

  let lastTick = 0;
  function progress(msg, part) {
    const now = performance.now();
    if (part != null && part < 1 && now - lastTick < 80) return; // cukup 12x per detik
    lastTick = now;
    if (msg != null) setText('rmFileStatus', msg);
    $('rmProgress').hidden = part == null;
    if (part != null) $('rmProgress').firstElementChild.style.transform = `scaleX(${part})`;
  }

  async function processFile(file, label, alive, base, span) {
    if (!isPdf(file)) {
      const text = await file.text();
      const pages = segmentRawTextToPages(text);
      const rec = newRecord({ fileName: file.name, file, text, pages, numPages: pages.length });
      evaluate(rec);
      return { rec, doc: null };
    }
    const doc = await openPdf(file);
    try {
      const read = await readPages(doc, (p, n) => progress(`${label}: membaca halaman ${p} dari ${n}`, base + span * 0.6 * (p / n)), alive);
      const sigMap = read && await inspectAllSignatures(doc, read.pages, (i, n) => progress(`${label}: mengecek tanda tangan ${i} dari ${n}`, base + span * (0.6 + 0.4 * (i / n))), alive);
      if (!sigMap) { closePdf(doc); return null; }
      const rec = newRecord({ fileName: file.name, file, text: joinText(read.pages), pages: read.pages, numPages: doc.numPages, isScan: read.chars < 30 * doc.numPages, sigMap });
      evaluate(rec);
      return { rec, doc };
    } catch (err) { closePdf(doc); throw err; }
  }

  async function openFiles(list) {
    const files = Array.from(list).filter((f) => isPdf(f) || isText(f));
    if (!files.length) { toast('Pilih file PDF atau teks (.txt, .csv, .json).', 'error'); return; }
    const my = ++session;
    const alive = () => my === session;
    stopOcr();
    showInput(true);
    thumbs.paused = true; // file baru didahulukan daripada gambar halaman pasien sebelumnya
    try {
      if (files.length === 1) {
        progress(`Membuka ${files[0].name}`, 0);
        const out = await processFile(files[0], files[0].name, alive, 0, 1);
        if (!out || !alive()) { if (out) closePdf(out.doc); return; }
        batch = [];
        activate(out.rec, out.doc);
        progress(`${files[0].name} selesai dibaca`, null);
      } else {
        const recs = [];
        for (let i = 0; i < files.length; i++) {
          const label = `File ${i + 1} dari ${files.length}, ${files[i].name}`;
          progress(label, i / files.length);
          try {
            const out = await processFile(files[i], label, alive, i / files.length, 1 / files.length);
            if (!out || !alive()) { if (out) closePdf(out.doc); return; }
            closePdf(out.doc); // dibuka lagi saat pasiennya dilihat, supaya RAM tidak menumpuk
            recs.push(out.rec);
          } catch (err) {
            if (!alive()) return;
            const why = pdfError(err);
            const rec = newRecord({ fileName: files[i].name, failed: why, anomalies: [`File gagal dibaca: ${why}`] });
            rec.score = { ...scoreOf([]), totalDocs: 1, issueDocNames: ['Gagal dibaca'] };
            recs.push(rec);
          }
        }
        batch = recs;
        progress(`Batch selesai: ${recs.length} file diperiksa di perangkat ini.`, null);
        await openRecord(0);
      }
    } catch (err) {
      if (!alive()) return;
      progress(`Gagal membaca berkas: ${pdfError(err)}`, null);
      toast('Gagal membaca berkas: ' + pdfError(err), 'error');
    } finally {
      if (alive() || !cur) { thumbs.paused = false; drawThumbs(); }
    }
  }

  // Ganti pasien aktif. `doc` = PDF miliknya, atau null bila berupa teks.
  function activate(rec, doc) {
    if (pdf && pdf !== doc) closePdf(pdf);
    pdf = doc;
    cur = rec;
    textDirty = false;
    Object.assign(view, { focus: null, ttdDoc: null, zoomDoc: null, splitPage: 1 });
    closeDialog('rmPdfZoomModal');
    $('rmTextInput').value = rec.text;
    $('rmQuickNoteInput').value = rec.note;
    $('rmPageSearchInput').value = '';
    updateCharMeta();
    showInput(false);
    renderAll();
    buildStrip();
    if (view.split) { if (pdf) paintSplit(1); else setSplit(false); }
  }

  async function openRecord(idx) {
    const rec = batch[idx];
    if (!rec) return;
    const my = ++session;
    stopOcr();
    activate(rec, null); // hasil langsung tampil, PDF menyusul
    if (!rec.file || !isPdf(rec.file) || rec.failed) return;
    try {
      const doc = await openPdf(rec.file);
      if (my !== session) { closePdf(doc); return; } // sudah pindah pasien lagi
      pdf = doc;
      renderAll();
      buildStrip();
    } catch (err) {
      if (my === session) toast('PDF tidak bisa dibuka lagi (mungkin sudah dipindah atau diubah): ' + pdfError(err), 'error');
    }
  }

  function analyzeText() {
    const raw = $('rmTextInput').value.trim();
    if (!raw) { toast('Tempel teks atau pilih PDF rekam medis terlebih dahulu.', 'error'); return; }
    if (cur && !textDirty) { evaluate(cur); showInput(false); renderAll(); return; }
    const pages = segmentRawTextToPages(raw);
    const same = cur && pdf && pages.length && pages.every((p) => p.pageNum <= pdf.numPages) && /---\s*HALAMAN\s+\d+/i.test(raw);
    if (same) { // koreksi teks hasil bacaan PDF: halaman lain dan TTD tetap
      const edited = new Map(pages.map((p) => [p.pageNum, p]));
      cur.pages = cur.pages.map((old) => {
        const p = edited.get(old.pageNum);
        return p && p.text !== old.text.trim() ? { ...old, text: p.text, docType: p.docType } : old;
      });
      cur.text = raw;
      textDirty = false;
      evaluate(cur);
      showInput(false);
      renderAll();
      buildStrip();
    } else {
      ++session;
      stopOcr();
      batch = [];
      const rec = newRecord({ text: raw, pages, numPages: pages.length });
      evaluate(rec);
      setText('rmFileStatus', '');
      activate(rec, null);
    }
  }

  // ---------- Tampilan ----------
  function showInput(open) {
    $('rmInputPanelWrap').hidden = !open;
    const b = $('btnRmToggleInputPanel');
    b.setAttribute('aria-expanded', String(open));
    b.lastElementChild.textContent = open ? 'Tutup panel file' : 'Buka file lain';
  }
  function updateCharMeta() {
    const v = $('rmTextInput').value;
    setText('rmCharMeta', `${v.length.toLocaleString('id-ID')} karakter · ${v.trim() ? v.trim().split(/\r?\n/).length : 0} baris`);
  }
  function renderFolderTabs() {
    const pkg = RM_PACKAGES[pkgKey()] || RM_PACKAGES.ranap;
    const li = (id, opt) => `<li class="${opt ? 'opt' : ''}" style="--c:${colorOf(id)}">${esc(shortName(id))}${opt ? ' <span class="sr">(opsional)</span>' : ''}</li>`;
    $('rmFolderTabs').innerHTML = pkg.required.map((id) => li(id)).join('') + pkg.optional.map((id) => li(id, true)).join('');
  }

  const CHIP = {
    complete: ['ok', () => 'Lengkap'],
    incomplete: ['warn', (d) => `Kurang ${d.issueItems}`],
    missing_doc: ['bad', () => 'Tidak ada'],
    optional_absent: ['', () => 'Opsional']
  };
  const chip = (d) => `<span class="chip ${CHIP[d.docStatus][0]}">${CHIP[d.docStatus][1](d)}</span>`;

  function renderAll() {
    $('rmResultArea').hidden = false;
    renderSummary();
    renderBatch();
    renderPatient();
    renderMap();
    renderDocs();
    renderChecklist();
    renderTtd();
    renderSearch();
    filterStrip();
    $('rmScanWarning').hidden = !cur.isScan;
    $('btnRmSplitView').hidden = !pdf;
    $('rmAnomalyBox').hidden = !cur.anomalies.length;
    $('rmAnomalyList').innerHTML = cur.anomalies.map((a) => `<li>${esc(a)}</li>`).join('');
  }

  function renderSummary() {
    const s = cur.score;
    const done = !cur.failed && !s.missingDocs && !s.incompleteDocs;
    const near = !cur.failed && !s.missingDocs && s.pct >= 75;
    setText('rmScorePercent', `${s.pct}%`);
    setText('rmScoreRatio', `${s.completeDocs}/${s.totalDocs} berkas lengkap`);
    $('rmScoreBar').style.transform = `scaleX(${s.pct / 100})`;
    document.querySelector('.score').className = 'score ' + (done ? '' : near ? 'warn' : 'bad');
    const stamp = $('rmGradeBadge');
    stamp.textContent = cur.failed ? 'Gagal dibaca' : done ? 'Lengkap' : near ? 'Perlu dilengkapi' : 'Belum lengkap';
    stamp.classList.toggle('hit', done);
    setText('rmSummaryLine', cur.failed ? cur.anomalies[0]
      : `${s.completeDocs} dari ${s.totalDocs} berkas lengkap, ${s.incompleteDocs} kurang isian atau TTD, ${s.missingDocs} tidak ada. TTD terlihat di ${s.ttdDone} dari ${s.ttdTotal} berkas.`);
  }

  function renderPatient() {
    const p = cur.info;
    const row = (k, v) => (v ? `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>` : '');
    const k = cur.klpcm;
    $('rmQuickPatientStrip').innerHTML = `
      <p class="who-rm">${p.noRm ? 'No. RM ' + esc(p.noRm) : 'No. RM belum terbaca'}</p>
      <p class="who-name">${esc(p.nama || cur.fileName)}</p>
      <dl>
        ${row('Dirawat', p.tglIn || p.tglOut ? `${p.tglIn || '?'} s.d. ${p.tglOut || '?'}` : '')}
        ${row('Diagnosis', p.diag)}${row('DPJP', p.dpjp)}${row('Halaman', String(cur.numPages || ''))}
        ${k ? `<div><dt>Asesmen awal</dt><dd><span class="chip ${k.onTime ? 'ok' : 'bad'}">${k.hours.toFixed(1).replace('.', ',')} jam, batas ${k.limitHours} jam</span></dd></div>` : ''}
      </dl>`;
  }

  // Peta bundel: halaman berurutan dengan jenis berkas sama digabung jadi satu pembatas.
  function renderMap() {
    const runs = [];
    cur.pages.forEach((p) => {
      const last = runs[runs.length - 1];
      if (last && last.id === p.docType) last.nums.push(p.pageNum);
      else runs.push({ id: p.docType, nums: [p.pageNum] });
    });
    const total = cur.pages.length || 1;
    const gone = cur.evaluations.filter((d) => d.docStatus === 'missing_doc');
    $('rmBundleMap').innerHTML = runs.map((r) => {
      const label = `${shortName(r.id)}, ${formatPageRange(r.nums)}`;
      const thin = r.nums.length / total < 0.045 && runs.length > 9;
      return `<li class="${thin ? 'thin' : ''}" style="--n:${r.nums.length};--c:${colorOf(r.id)}"><button type="button" data-map="${esc(r.id)}" data-page="${r.nums[0]}" title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${view.focus === r.id}"><b>${esc(shortName(r.id))}</b><span>${formatPageRange(r.nums)}</span></button></li>`;
    }).join('') + gone.map((d) => `<li class="gap"><button type="button" data-map="${d.docId}" title="${esc(d.name)} tidak ada di bundel" aria-pressed="${view.focus === d.docId}"><b>${esc(d.shortName)}</b><span>Tidak ada</span></button></li>`).join('');
  }

  function renderDocs() {
    let docs = cur.evaluations.slice();
    if (view.hideDone) docs = docs.filter((d) => d.docStatus !== 'complete' && d.docStatus !== 'optional_absent');
    if (view.issuesFirst) {
      const rank = { missing_doc: 0, incomplete: 1, complete: 2, optional_absent: 3 };
      docs.sort((a, b) => rank[a.docStatus] - rank[b.docStatus]);
    }
    $('rmDocsGrid').innerHTML = docs.map((d) => `
      <li class="${d.docStatus === 'optional_absent' ? 'absent' : ''}" style="--c:${d.color}">
        <button type="button" class="doc" data-doc-card="${d.docId}" aria-pressed="${view.focus === d.docId}">
          <span><b>${esc(d.shortName)}</b><small>${d.found ? `${formatPageRange(d.pageNums)} · ${d.completeItems}/${d.totalItems} isian` : 'Tidak ada di bundel'}</small></span>
          ${chip(d)}
        </button>
        ${d.docStatus === 'optional_absent' ? `<button type="button" class="link" data-mark-required="${d.docId}">Wajibkan</button>` : ''}
      </li>`).join('') || '<li class="muted">Semua berkas wajib sudah lengkap.</li>';
  }

  const ITEM = { complete: ['ok', 'check'], review: ['warn', 'alert'], missing: ['bad', 'x'] };
  function docCard(d) {
    if (!d.found) {
      const wajibPaket = (RM_PACKAGES[pkgKey()] || RM_PACKAGES.ranap).required.includes(d.docId);
      return `<section class="card gone" data-doc="${d.docId}" style="--c:${d.color}">
        <header><h3>${esc(d.name)}</h3>${chip(d)}${!wajibPaket && d.isRequired ? `<div class="row"><button type="button" class="link" data-unmark-required="${d.docId}">Jadikan opsional</button></div>` : ''}</header>
        <p>${d.isRequired ? 'Berkas wajib ini tidak ditemukan di halaman mana pun.' + (pdf ? ' Kalau sebenarnya ada, pilih jenis berkasnya di bagian Halaman PDF.' : '') : 'Berkas opsional ini tidak ada di bundel.'}</p>
      </section>`;
    }
    const onlyIssues = view.filter === 'issue' && !view.focus;
    const items = d.items.filter((i) => !onlyIssues || i.status !== 'complete').map((i) => {
      const [cls, ic] = ITEM[i.status];
      const b = (st, label) => `<button type="button" data-rm-set="${d.docId}:${esc(i.id)}:${st}" aria-pressed="${i.status === st}">${label}</button>`;
      return `<li class="item ${cls}">${icon(ic)}
        <div><b>${esc(i.label)}</b>${i.manualOverride ? ' <em>dikoreksi petugas</em>' : ''}
          ${i.evidence ? `<p class="ev">${esc(i.evidence)}</p>` : ''}${i.note ? `<p class="nt">${esc(i.note)}</p>` : ''}</div>
        <div class="seg" role="group" aria-label="Status ${esc(i.label)}">${b('complete', 'Lengkap')}${b('review', 'Cek')}${b('missing', 'Kurang')}</div>
      </li>`;
    }).join('');
    const first = d.pageNums[0];
    const last = d.pageNums[d.pageNums.length - 1];
    return `<section class="card" data-doc="${d.docId}" style="--c:${d.color}">
      <header><h3>${esc(d.name)}</h3><span class="muted num">${formatPageRange(d.pageNums)}</span>${chip(d)}
        ${pdf ? `<div class="row"><button type="button" class="link" data-jump-page="${d.docId}:${first}">Buka hal ${first}</button>${d.needsTtd ? `<button type="button" class="link" data-doc-pick-ttd="${d.docId}:${last}">Pilih area TTD</button>` : ''}</div>` : ''}
      </header><ul>${items}</ul></section>`;
  }
  function renderChecklist() {
    const docs = cur.evaluations.filter((d) => {
      if (view.focus) return d.docId === view.focus;
      if (view.filter === 'issue') return d.docStatus === 'incomplete' || d.docStatus === 'missing_doc';
      if (view.filter === 'complete') return d.docStatus === 'complete';
      return d.isRequired || d.found;
    });
    $('rmChecklistContainer').innerHTML = docs.map(docCard).join('')
      || `<p class="empty">${cur.failed ? 'File ini tidak bisa dibaca.' : view.filter === 'complete' ? 'Belum ada berkas yang lengkap.' : 'Tidak ada yang perlu dilengkapi.'}</p>`;
    document.querySelectorAll('[data-rm-filter]').forEach((b) => press(b, !view.focus && b.dataset.rmFilter === view.filter));
    const f = $('btnRmClearDocFocus');
    f.hidden = !view.focus;
    f.innerHTML = view.focus ? `Hanya ${esc(shortName(view.focus))} ${icon('x')}` : '';
  }

  // Satu status diubah: cukup gambar ulang kartu itu dan ringkasannya, fokus keyboard tetap.
  function setItem(docId, itemId, status, note) {
    const i = cur.evaluations.findIndex((d) => d.docId === docId);
    const item = i >= 0 && cur.evaluations[i].items.find((x) => x.id === itemId);
    if (!item) return;
    if (note == null && status === 'complete') note = ''; // petugas menyatakan lengkap: peringatan otomatisnya gugur
    cur.manual[`${docId}:${itemId}`] = { status, note };
    Object.assign(item, { status, manualOverride: true });
    if (note != null) item.note = note;
    cur.evaluations[i] = computeDocSummary(cur.evaluations[i]);
    cur.score = scoreOf(cur.evaluations);
    renderSummary();
    renderBatch();
    renderMap();
    renderDocs();
    filterStrip();
    const card = document.querySelector(`.card[data-doc="${docId}"]`);
    if (card && (view.filter === 'all' || view.focus)) card.outerHTML = docCard(cur.evaluations[i]);
    else renderChecklist();
    const again = document.querySelector(`[data-rm-set="${docId}:${itemId}:${status}"]`);
    if (again && document.activeElement === document.body) again.focus({ preventScroll: true });
  }

  function setFocus(docId, page) {
    view.focus = view.focus === docId ? null : docId;
    if (view.focus && cur.sigMap[docId]) { view.ttdDoc = docId; renderTtd(); }
    renderMap();
    renderDocs();
    renderChecklist();
    if (view.focus && view.split && page) paintSplit(page);
    if (view.focus && matchMedia('(max-width: 1000px)').matches) $('rmChecklistContainer').scrollIntoView({ block: 'start' });
  }

  function renderTtd() {
    const ids = Object.keys(cur.sigMap);
    $('rmTtdInspectCard').hidden = !ids.length;
    if (!ids.length) return;
    if (!cur.sigMap[view.ttdDoc]) view.ttdDoc = ids.find((id) => cur.sigMap[id].visualStatus !== 'ink_found') || ids[0];
    $('rmTtdDocSelect').innerHTML = ids.map((id) => `<option value="${id}"${id === view.ttdDoc ? ' selected' : ''}>${esc(shortName(id))}, hal ${cur.sigMap[id].pageNum}</option>`).join('');
    const s = cur.sigMap[view.ttdDoc];
    $('rmTtdCropImg').src = s.cropDataUrl;
    $('rmTtdCropWrap').hidden = false;
    const [cls, label, text] = {
      ink_found: ['ok', 'Goresan terdeteksi', `Ada goresan tinta ${s.hint}, halaman ${s.pageNum}.`],
      ink_borderline: ['warn', 'Perlu dilihat', `Ada goresan tipis ${s.hint}, halaman ${s.pageNum}. Kalau kotaknya meleset, pilih area TTD sendiri.`],
      ink_empty: ['bad', 'Tampak kosong', `Tidak ada goresan tinta ${s.hint}, halaman ${s.pageNum}. Kalau TTD ada di tempat lain, pilih areanya.`]
    }[s.visualStatus];
    $('rmTtdStatusBadge').className = 'chip ' + cls;
    setText('rmTtdStatusBadge', label);
    setText('rmTtdDetailText', text);
    setText('rmTtdMetricText', `Kepadatan tinta ${(s.inkRatio * 100).toFixed(1).replace('.', ',')}%, sebaran ${s.inkSpread} blok`);
  }
  function confirmTtd(status, note) {
    const d = cur && cur.evaluations.find((x) => x.docId === view.ttdDoc);
    const item = d && d.items.find((i) => i.isTtd);
    if (!item) return;
    setItem(d.docId, item.id, status, note);
    toast(`TTD ${d.shortName}: ${status === 'complete' ? 'ada' : 'belum ada'}.`);
  }

  function renderSearch() {
    const q = $('rmPageSearchInput').value.trim().toLowerCase();
    const list = $('rmPageSearchResults');
    list.hidden = q.length < 2;
    if (q.length < 2) { list.innerHTML = ''; setText('rmPageSearchMeta', ''); return; }
    const mark = (s) => { const i = s.toLowerCase().indexOf(q); return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length)); };
    const hits = [];
    for (const p of cur ? cur.pages : []) {
      const found = p.text.split(/\r?\n/).filter((l) => l.toLowerCase().includes(q)).slice(0, 2);
      if (found.length) hits.push(`<li><b class="num">Hal ${p.pageNum}</b><div><p>${found.map((l) => mark(cleanVal(l).slice(0, 110))).join(' · ')}</p><span class="muted">${esc(shortName(p.docType))}</span></div><button type="button" class="link" data-search-jump="${esc(p.docType)}:${p.pageNum}">${pdf ? 'Buka' : 'Lihat berkas'}</button></li>`);
    }
    setText('rmPageSearchMeta', `${hits.length} halaman`);
    list.innerHTML = hits.join('') || '<li>Kata ini tidak ada di halaman mana pun.</li>';
  }

  // ---------- Pratinjau halaman: digambar hanya saat terlihat ----------
  const thumbs = { io: null, wanted: new Set(), drawn: new Set(), busy: false, paused: false };
  function clearStrip() {
    if (thumbs.io) thumbs.io.disconnect();
    thumbs.wanted.clear();
    thumbs.drawn.clear();
    $('rmPdfPreviewStrip').innerHTML = '';
  }
  function buildStrip() {
    clearStrip();
    thumbs.paused = false;
    $('rmPdfPreviewWrap').hidden = !pdf;
    if (!pdf) return;
    setText('rmPdfPageInfo', `${pdf.numPages} halaman`);
    const strip = $('rmPdfPreviewStrip');
    strip.innerHTML = cur.pages.map((p) => `
      <div class="pg" data-preview-page="${p.pageNum}" style="--c:${colorOf(p.docType)}">
        <button type="button" data-open-page="${p.pageNum}" aria-label="Perbesar halaman ${p.pageNum}"><canvas width="1" height="1"></canvas><span>Hal ${p.pageNum}</span></button>
        <select data-page-type="${p.pageNum}" aria-label="Jenis berkas halaman ${p.pageNum}"><option value="${esc(p.docType)}">${esc(shortName(p.docType))}</option></select>
      </div>`).join('');
    strip.scrollLeft = 0;
    thumbs.io = new IntersectionObserver((es) => {
      es.forEach((e) => {
        const n = Number(e.target.dataset.previewPage);
        if (e.isIntersecting) thumbs.wanted.add(n);
        else {
          thumbs.wanted.delete(n);
          if (thumbs.drawn.size > 60 && thumbs.drawn.delete(n)) blank(e.target.querySelector('canvas'));
        }
      });
      drawThumbs();
    }, { root: strip, rootMargin: '0px 160px' });
    strip.querySelectorAll('.pg').forEach((c) => thumbs.io.observe(c));
    filterStrip();
  }
  async function drawThumbs() {
    if (thumbs.busy) return;
    thumbs.busy = true;
    try {
      let n;
      while (pdf && !thumbs.paused && (n = [...thumbs.wanted].find((x) => !thumbs.drawn.has(x)))) {
        const doc = pdf;
        thumbs.drawn.add(n);
        const cv = document.querySelector(`[data-open-page="${n}"] canvas`);
        try { if (cv) await paint(cv, n, { width: 146 * Math.min(2, devicePixelRatio || 1) }); } catch (_) { if (doc === pdf) thumbs.wanted.delete(n); }
      }
    } finally { thumbs.busy = false; }
  }
  function filterStrip() {
    const bad = new Set(cur.evaluations.filter((d) => d.docStatus === 'incomplete' || d.docStatus === 'missing_doc').map((d) => d.docId));
    const type = new Map(cur.pages.map((p) => [String(p.pageNum), p.docType]));
    document.querySelectorAll('[data-preview-page]').forEach((c) => {
      const t = type.get(c.dataset.previewPage);
      c.hidden = view.previewIssues && !(bad.has(t) || t === 'lainnya');
    });
  }
  async function setPageType(n, id) {
    const rec = cur;
    const page = rec.pages.find((p) => p.pageNum === n);
    if (!page || !pdf) return;
    const old = page.docType;
    page.docType = id;
    document.querySelector(`[data-preview-page="${n}"]`).style.setProperty('--c', colorOf(id));
    // TTD dicek ulang untuk berkas baru, dan untuk berkas lama bila halaman ini yang dipakai
    for (const docId of [old, id]) {
      if (!(RM_DOC_MAP[docId] || {}).needsTtd) continue;
      const last = rec.pages.filter((p) => p.docType === docId).pop();
      if (docId === old && rec.sigMap[old] && rec.sigMap[old].pageNum !== n) continue;
      if (!last) { delete rec.sigMap[docId]; continue; }
      try { rec.sigMap[docId] = await inspectSignature(pdf, docId === id ? n : last.pageNum); } catch (_) {}
    }
    rec.text = joinText(rec.pages);
    evaluate(rec);
    if (rec !== cur) return;
    if (!textDirty) $('rmTextInput').value = rec.text;
    if (rec.sigMap[id]) view.ttdDoc = id;
    renderAll();
    toast(`Halaman ${n} dicatat sebagai ${shortName(id)}.`);
  }

  // ---------- Layar pisah dan zoom ----------
  function setSplit(active) {
    view.split = !!active && !!pdf;
    $('rmSplitPdfPane').hidden = !view.split;
    $('rmSplitContainer').classList.toggle('split', view.split);
    press($('btnRmSplitView'), view.split);
    if (view.split) paintSplit(view.splitPage);
    else blank($('rmSplitCanvas'));
  }
  async function paintSplit(n) {
    if (!pdf) return;
    view.splitPage = Math.max(1, Math.min(pdf.numPages, n));
    const p = cur.pages.find((x) => x.pageNum === view.splitPage);
    setText('rmSplitPageLabel', `Hal ${view.splitPage} dari ${pdf.numPages}, ${shortName(p && p.docType)}`);
    const width = Math.max(320, $('rmSplitCanvas').parentElement.clientWidth - 18) * Math.min(2, devicePixelRatio || 1);
    try { await paint($('rmSplitCanvas'), view.splitPage, { width, rotate: cur.rotations[view.splitPage] || 0 }); } catch (_) {}
  }

  const zoomScale = () => INK_SCALE * ((devicePixelRatio || 1) > 1.25 ? 1.6 : 1);
  let zoomBase = null; // skala kanvas yang sedang tampil; null = belum siap diukur
  async function openZoom(n, force) {
    if (!pdf) return;
    if (view.split && !force) { paintSplit(n); return; }
    view.zoomPage = Math.max(1, Math.min(pdf.numPages, n));
    const rot = cur.rotations[view.zoomPage] || 0;
    setText('rmPdfZoomTitle', `Halaman ${view.zoomPage} dari ${pdf.numPages}${view.zoomDoc ? `, TTD ${shortName(view.zoomDoc)}` : ''}`);
    setText('rmPdfZoomStatus', 'Tarik kotak di atas tanda tangan untuk mengeceknya. Tombol panah: pindah halaman.');
    $('rmPdfDragBox').hidden = true;
    zoomBase = null;
    openDialog('rmPdfZoomModal');
    const scale = zoomScale();
    try {
      if (await paint($('rmPdfZoomCanvas'), view.zoomPage, { scale, rotate: rot })) {
        $('rmPdfZoomCanvas').style.width = Math.round($('rmPdfZoomCanvas').width * INK_SCALE / scale) + 'px';
        zoomBase = scale;
      }
    } catch (_) { setText('rmPdfZoomStatus', 'Halaman ini gagal digambar.'); }
  }
  const zoomStep = (d) => { const n = view.zoomPage + d; if (pdf && n >= 1 && n <= pdf.numPages) openZoom(n, true); };
  function rotate(page, redraw) { cur.rotations[page] = ((cur.rotations[page] || 0) + 90) % 360; redraw(page, true); }

  function openDialog(id) { const d = $(id); if (!d.open) d.showModal(); }
  function closeDialog(id) { const d = $(id); if (d.open) d.close(); }

  (() => { // tarik kotak TTD
    const cv = $('rmPdfZoomCanvas');
    const box = $('rmPdfDragBox');
    let start = null;
    const at = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)), r };
    };
    const rectOf = (p) => ({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) });
    cv.addEventListener('pointerdown', (e) => {
      if (zoomBase == null || e.button) return;
      start = at(e);
      cv.setPointerCapture(e.pointerId);
      Object.assign(box.style, { left: start.x + 'px', top: start.y + 'px', width: 0, height: 0 });
      box.hidden = false;
    });
    cv.addEventListener('pointermove', (e) => {
      if (!start) return;
      const q = rectOf(at(e));
      Object.assign(box.style, { left: q.x + 'px', top: q.y + 'px', width: q.w + 'px', height: q.h + 'px' });
    });
    cv.addEventListener('pointercancel', () => { start = null; box.hidden = true; });
    cv.addEventListener('pointerup', (e) => {
      if (!start) return;
      const p = at(e);
      const q = rectOf(p);
      start = null;
      if (q.w < 18 || q.h < 12) { box.hidden = true; return; }
      const k = cv.width / p.r.width;
      let src = cv;
      let area = [q.x * k, q.y * k, q.w * k, q.h * k];
      if (zoomBase !== INK_SCALE) { // samakan ke skala acuan supaya ambang tinta tetap sama
        const f = INK_SCALE / zoomBase;
        src = document.createElement('canvas');
        src.width = Math.max(20, Math.round(area[2] * f));
        src.height = Math.max(20, Math.round(area[3] * f));
        src.getContext('2d').drawImage(cv, ...area, 0, 0, src.width, src.height);
        area = [0, 0, src.width, src.height];
      }
      const page = cur.pages.find((x) => x.pageNum === view.zoomPage);
      const docId = view.zoomDoc || (page && RM_DOC_MAP[page.docType] ? page.docType : view.ttdDoc) || 'resume_medis';
      const m = measureInk(src, ...area);
      cur.sigMap[docId] = { ...m, pageNum: view.zoomPage, hint: 'di kotak yang Anda pilih' };
      const ttd = RM_DOC_MAP[docId].rules.find((r) => r.isTtd);
      if (ttd) delete cur.manual[`${docId}:${ttd.id}`]; // pengukuran baru menggantikan konfirmasi lama
      view.ttdDoc = docId;
      evaluate(cur);
      renderAll();
      setText('rmPdfZoomStatus', `TTD ${shortName(docId)}: ${{ ink_found: 'goresan terdeteksi', ink_borderline: 'goresan tipis, perlu dilihat', ink_empty: 'tampak kosong' }[m.visualStatus]} (tinta ${(m.inkRatio * 100).toFixed(1).replace('.', ',')}%).`);
    });
  })();

  // ---------- OCR lokal ----------
  let ocr = null; // { workers, stop }
  function stopOcr() {
    if (!ocr) return;
    ocr.stop = true;
    ocr.workers.forEach((w) => w.terminate().catch(() => {}));
    ocr = null;
    setText('btnRmRunOcr', 'Baca teks scan (OCR)');
    setText('rmOcrProgress', '');
  }
  const b64bytes = (s) => { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
  const hasSimd = () => { try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (_) { return false; } };

  async function runOcr() {
    if (ocr) { ocr.stop = true; setText('rmOcrProgress', 'Menghentikan setelah halaman ini...'); return; }
    if (!pdf) { toast('Buka PDF hasil scan terlebih dahulu.', 'error'); return; }
    const my = session;
    const rec = cur;
    const doc = pdf;
    const job = (ocr = { workers: [], stop: false });
    const alive = () => my === session && ocr === job;
    const say = (s) => { if (alive()) setText('rmOcrProgress', s); };
    setText('btnRmRunOcr', 'Hentikan');
    try {
      say('Menyiapkan mesin OCR dari folder lokal...');
      await loadScript('./vendor/ocr/tesseract.min.js');
      // Inti OCR digabung ke dalam worker, jadi worker tidak perlu memuat apa pun lagi
      const workerPath = await workerUrl('ocr', [[hasSimd() ? './vendor/ocr/core-simd.src.js' : './vendor/ocr/core.src.js', '__OCR_CORE_SRC'], ['./vendor/ocr/worker.src.js', '__OCR_WORKER_SRC']]);
      await Promise.all([loadScript('./vendor/ocr/ind.js'), loadScript('./vendor/ocr/eng.js')]);
      if (!alive()) return;
      const n = Math.min(doc.numPages, (navigator.hardwareConcurrency || 2) >= 4 && (navigator.deviceMemory || 4) >= 4 ? 2 : 1);
      // Satu worker dipakai untuk semua halaman (dulu mesin OCR dimuat ulang di setiap halaman)
      job.workers = await Promise.all(Array.from({ length: n }, () => Tesseract.createWorker(
        [{ code: 'ind', data: b64bytes(self.__OCR_IND) }, { code: 'eng', data: b64bytes(self.__OCR_ENG) }], 1,
        { workerPath, workerBlobURL: false, cacheMethod: 'none', logger: () => {} })));
      if (!alive()) { job.workers.forEach((w) => w.terminate()); return; }

      const texts = new Map();
      let next = 1;
      const t0 = performance.now();
      const status = () => {
        const done = texts.size;
        const left = done ? Math.round(((performance.now() - t0) / done) * (doc.numPages - done) / 1000) : 0;
        say(`${done} dari ${doc.numPages} halaman terbaca${left > 4 ? `, sisa sekitar ${left > 90 ? Math.round(left / 60) + ' menit' : left + ' detik'}` : ''}`);
      };
      status();
      await Promise.all(job.workers.map(async (w) => {
        while (!job.stop && next <= doc.numPages) {
          const p = next++;
          const { canvas } = await renderPage(doc, p, { scale: 1.7 });
          const blob = await new Promise((ok) => canvas.toBlob(ok));
          canvas.width = 0;
          const image = new Uint8Array(await blob.arrayBuffer());
          if (!alive()) return; // pasien sudah diganti, worker sudah dimatikan
          const res = await w.recognize(image);
          if (!alive()) return;
          texts.set(p, (res.data && res.data.text) || '');
          status();
        }
      }));
      if (!alive() || !texts.size) return;

      let prev = null;
      rec.pages = rec.pages.map((pg) => {
        if (!texts.has(pg.pageNum)) return pg;
        const text = texts.get(pg.pageNum);
        prev = classifyPageText(text, prev);
        return { ...pg, text, docType: prev };
      });
      rec.text = joinText(rec.pages);
      say('Mengecek tanda tangan...');
      const sig = await inspectAllSignatures(doc, rec.pages, () => {}, alive);
      if (!sig) return;
      rec.sigMap = sig;
      const all = texts.size === doc.numPages;
      if (all) rec.isScan = false;
      else rec.anomalies = [];
      evaluate(rec);
      if (!all) rec.anomalies.unshift(`OCR baru membaca ${texts.size} dari ${doc.numPages} halaman, jadi berkas yang "tidak ada" bisa saja berada di halaman yang belum dibaca.`);
      $('rmTextInput').value = rec.text;
      textDirty = false;
      updateCharMeta();
      renderAll();
      buildStrip();
      say(`OCR selesai: ${texts.size} dari ${doc.numPages} halaman terbaca.`);
      toast(`OCR selesai: ${texts.size} dari ${doc.numPages} halaman terbaca.`);
    } catch (err) {
      if (alive()) { say('Gagal menjalankan OCR.'); toast((err && err.message) || 'Gagal menjalankan OCR.', 'error'); }
    } finally {
      job.workers.forEach((w) => w.terminate().catch(() => {}));
      if (ocr === job) { ocr = null; setText('btnRmRunOcr', 'Baca teks scan (OCR)'); }
    }
  }

  // ---------- Cek massal ----------
  function renderBatch() {
    $('rmBatchArea').hidden = batch.length < 2;
    if (batch.length < 2) return;
    const idx = batch.indexOf(cur);
    const done = batch.filter((r) => r.checkedDone).length;
    const pass = batch.filter((r) => !r.score.issueDocNames.length).length;
    const avg = Math.round(batch.reduce((a, r) => a + r.score.pct, 0) / batch.length);
    setText('rmBatchMeta', `${batch.length} bundel PDF · Sedang dibuka: #${idx + 1}`);
    $('rmBatchStats').innerHTML = [[`${done}/${batch.length}`, 'sudah dicek'], [`${pass}/${batch.length}`, 'lengkap semua'], [batch.length - pass, 'perlu dilengkapi'], [avg + '%', 'rata-rata skor']]
      .map(([v, k]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    $('btnRmBatchPrev').disabled = idx <= 0;
    $('btnRmBatchNext').disabled = idx >= batch.length - 1;
    $('rmBatchTbody').innerHTML = batch.map((r, i) => {
      const bad = r.score.issueDocNames;
      return `<tr class="${r === cur ? 'sel' : r.checkedDone ? 'done' : ''}">
        <td><input type="checkbox" data-batch-check="${i}"${r.checkedDone ? ' checked' : ''} aria-label="${esc(r.fileName)} sudah dicek" /></td>
        <td class="file" title="${esc(r.fileName)}">${esc(r.fileName)}</td>
        <td><span class="chip ${!bad.length ? 'ok' : r.score.pct >= 70 ? 'warn' : 'bad'}">${r.score.pct}%</span></td>
        <td>${bad.length ? esc(bad.slice(0, 3).join(', ')) + (bad.length > 3 ? ` dan ${bad.length - 3} lainnya` : '') : 'Lengkap semua'}</td>
        <td>${r.score.ttdDone}/${r.score.ttdTotal}</td>
        <td><button type="button" class="btn" data-batch-open="${i}"${r === cur ? ' disabled' : ''}>${r === cur ? 'Dibuka' : 'Buka'}</button></td></tr>`;
    }).join('');
  }

  // ---------- Ekspor ----------
  // Sensor: semua kemunculan nama dan nomor identitas pasien, di bagian mana pun, diganti.
  function redactor(rec) {
    if (!$('rmMaskPrivacy').checked) return (s) => String(s == null ? '' : s);
    const names = new Set();
    const nums = new Set();
    for (const p of rec.pages) {
      for (const line of p.text.split(/\r?\n/)) {
        const nm = line.match(/\bnama(?:\s*(?:pasien|lengkap))?\s*[:=]\s*(.+)$/i);
        if (nm) {
          const v = cleanVal(nm[1]).split(/\s{2,}|\s(?:no\.?\s*rm|tgl|tanggal|umur|usia|jk|l\/p)\b/i)[0].replace(/\(.*$/, '').trim();
          if (/[a-z]{3,}/i.test(v)) names.add(v);
        }
        const rm = line.match(/\b(?:no\.?\s*rm|nomor\s*rekam\s*medis|no\.?\s*rekam\s*medis|norm|mrn)[\s:=#-]*([0-9][0-9.\s-]{1,14}[0-9])/i);
        if (rm) nums.add(rm[1].trim());
      }
    }
    if (rec.info.nama) names.add(rec.info.nama.replace(/\(.*$/, '').trim());
    const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const words = [...names].filter((s) => s.length > 2).concat([...nums]).sort((a, b) => b.length - a.length).map(lit);
    const known = words.length ? new RegExp(words.join('|'), 'gi') : null;
    return (s) => {
      let t = String(s == null ? '' : s);
      if (known) t = t.replace(known, '[Disensor]');
      return t
        .replace(/\b(nama(?:\s*(?:pasien|lengkap))?\s*[:=]\s*)[^|·]+/gi, '$1[Disensor] ')
        .replace(/\b((?:tanggal|tgl\.?|tempat)\s*lahir\s*[:=]\s*|ttl\s*[:=]\s*)[^|·]+/gi, '$1[Disensor] ')
        .replace(/\b\d{4}R\d{7}V\d{6}\b|\b\d{13}\b|\b\d{16}\b/gi, '[Disensor]')
        .replace(/ +$/, '');
    };
  }

  function summaryText() {
    const red = redactor(cur);
    const s = cur.score;
    const sel = $('rmFormType');
    const L = ['LAPORAN KELENGKAPAN BERKAS REKAM MEDIS (QithLab RM, diproses lokal)',
      `File: ${$('rmMaskPrivacy').checked ? '[Disensor]' : cur.fileName}`,
      `Paket layanan: ${sel.options[sel.selectedIndex].text}`,
      `Ringkasan: ${s.completeDocs}/${s.totalDocs} berkas lengkap (${s.pct}%)`, ''];
    if (cur.note.trim()) L.push(`Catatan petugas: ${red(cur.note.trim())}`, '');
    if (cur.anomalies.length) L.push('Perlu diperiksa:', ...cur.anomalies.map((a, i) => `${i + 1}. ${red(a)}`), '');
    L.push('Status per berkas:');
    s.audited.forEach((d, i) => {
      const pg = formatPageRange(d.pageNums);
      L.push(d.docStatus === 'missing_doc' ? `${i + 1}. [TIDAK ADA] ${d.name}`
        : d.docStatus === 'complete' ? `${i + 1}. [LENGKAP] ${d.name} (${pg})`
          : `${i + 1}. [TIDAK LENGKAP] ${d.name} (${pg}). Kurang: ${d.items.filter((x) => x.status !== 'complete').map((x) => x.label).join('; ')}`);
    });
    return L.join('\n');
  }

  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function csv(rows) {
    const cell = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+@\t\r]/.test(s) || /^-./.test(s)) s = "'" + s; // jangan sampai dianggap rumus oleh Excel
      return '"' + s.replace(/"/g, '""') + '"';
    };
    return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
  }
  const LABEL = { complete: 'LENGKAP', review: 'PERLU CEK', missing: 'KURANG' };

  function exportCsv() {
    const red = redactor(cur);
    const rows = [['Berkas RM', 'Halaman', 'Status Berkas', 'Elemen Wajib', 'Status Elemen', 'Bukti Terdeteksi', 'Catatan']];
    cur.score.audited.forEach((d) => {
      if (!d.found) { rows.push([d.name, '-', 'BERKAS TIDAK ADA', '-', 'TIDAK ADA', '', 'Berkas wajib belum ditemukan di PDF']); return; }
      d.items.forEach((i) => rows.push([d.name, formatPageRange(d.pageNums), d.docStatus === 'complete' ? 'LENGKAP' : 'TIDAK LENGKAP', i.label, LABEL[i.status], red(i.evidence), red(i.note)]));
    });
    cur.anomalies.forEach((a) => rows.push(['Perlu diperiksa', '-', '-', '-', '-', red(a), '']));
    if (cur.note.trim()) rows.push(['Catatan petugas', '-', '-', '-', '-', red(cur.note.trim()), '']);
    download(`audit-berkas-rm-${today()}.csv`, csv(rows), 'text/csv;charset=utf-8');
    toast('Laporan CSV diunduh.');
  }
  function exportBatchCsv() {
    const mask = $('rmMaskPrivacy').checked;
    const rows = [['No', 'Nama File PDF', 'Sudah Dicek', 'Skor (%)', 'Berkas Lengkap', 'TTD Tulis', 'Berkas Tidak Lengkap / Tidak Ada', 'Catatan']];
    batch.forEach((r, i) => rows.push([i + 1, mask ? `Bundel_RM_${i + 1}.pdf` : r.fileName, r.checkedDone ? 'Ya' : 'Belum', r.score.pct, `${r.score.completeDocs} dari ${r.score.totalDocs}`, `${r.score.ttdDone} dari ${r.score.ttdTotal}`,
      r.score.issueDocNames.join('; ') || 'Semua lengkap', redactor(r)(r.note)]));
    download(`rekap-batch-berkas-rm-${today()}.csv`, csv(rows), 'text/csv;charset=utf-8');
    toast('Rekap CSV diunduh.');
  }

  async function exportPdf() {
    const btn = $('btnRmExportPdf');
    btn.disabled = true;
    try {
      await loadScript('./vendor/pdf-lib.min.js');
      const red = redactor(cur);
      const { PDFDocument, StandardFonts, rgb } = PDFLib;
      const out = await PDFDocument.create();
      const reg = await out.embedFont(StandardFonts.Helvetica);
      const bold = await out.embedFont(StandardFonts.HelveticaBold);
      const ascii = (s) => String(s || '').replace(/[–—]/g, '-').replace(/·/g, '|').replace(/≤/g, '<=').replace(/°/g, ' ').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
      const INK = rgb(0.08, 0.09, 0.17), PEN = rgb(0.106, 0.184, 0.588), OK = rgb(0.03, 0.41, 0.25), WARN = rgb(0.54, 0.31, 0), BAD = rgb(0.67, 0.13, 0.1), GREY = rgb(0.33, 0.36, 0.48);
      const X = 42, W = 511;
      let page = out.addPage([595.28, 841.89]);
      let y = 800;
      const need = (h) => { if (y - h < 48) { page = out.addPage([595.28, 841.89]); y = 800; } };
      const wrap = (text, font, size, width) => {
        const lines = [];
        let cur2 = '';
        for (let w of ascii(text).split(' ')) {
          while (font.widthOfTextAtSize(w, size) > width) { // kata yang lebih panjang dari kolom dipenggal
            let k = w.length;
            while (font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
            if (cur2) { lines.push(cur2); cur2 = ''; }
            lines.push(w.slice(0, k));
            w = w.slice(k);
          }
          const t = cur2 ? cur2 + ' ' + w : w;
          if (font.widthOfTextAtSize(t, size) > width) { lines.push(cur2); cur2 = w; } else cur2 = t;
        }
        if (cur2) lines.push(cur2);
        return lines.length ? lines : [''];
      };
      const para = (text, font, size, color, indent = 0) => wrap(text, font, size, W - indent).forEach((ln) => { need(size + 4); page.drawText(ln, { x: X + indent, y, size, font, color }); y -= size + 3.5; });

      const s = cur.score;
      page.drawRectangle({ x: X, y: y - 46, width: W, height: 54, color: PEN });
      page.drawText('LAPORAN KELENGKAPAN BERKAS REKAM MEDIS', { x: X + 14, y: y - 18, size: 13, font: bold, color: rgb(1, 1, 1) });
      page.drawText(`Tanggal ${today()}   Skor ${s.pct}%   Berkas lengkap ${s.completeDocs} dari ${s.totalDocs}   Sensor identitas ${$('rmMaskPrivacy').checked ? 'aktif' : 'tidak aktif'}`, { x: X + 14, y: y - 36, size: 9, font: reg, color: rgb(0.9, 0.92, 1) });
      y -= 66;
      if (!$('rmMaskPrivacy').checked) { para(`No. RM ${cur.info.noRm || '-'}   Nama ${cur.info.nama || '-'}`, bold, 10, INK); y -= 4; }
      if (cur.note.trim()) { para('Catatan petugas: ' + red(cur.note.trim()), reg, 9, INK); y -= 5; }
      if (cur.anomalies.length) {
        para('Perlu diperiksa', bold, 9.5, BAD);
        cur.anomalies.forEach((a) => para('- ' + red(a), reg, 8.5, BAD, 6));
        y -= 6;
      }
      s.audited.forEach((d) => {
        need(46);
        const [t, c] = { complete: ['LENGKAP', OK], incomplete: ['TIDAK LENGKAP', WARN], missing_doc: ['TIDAK ADA', BAD] }[d.docStatus];
        page.drawRectangle({ x: X, y: y - 5, width: W, height: 18, color: rgb(0.93, 0.94, 0.99) });
        page.drawText(wrap(`${d.name} (${formatPageRange(d.pageNums)})`, bold, 9, 390)[0], { x: X + 6, y, size: 9, font: bold, color: INK });
        page.drawText(t, { x: X + W - 6 - bold.widthOfTextAtSize(t, 9), y, size: 9, font: bold, color: c });
        y -= 19;
        if (!d.found) { para('Berkas wajib ini belum ditemukan di PDF.', reg, 8.5, BAD, 6); y -= 6; return; }
        d.items.forEach((i) => {
          const a = wrap(i.label, reg, 8.5, 205);
          const b = wrap(red(i.evidence || i.note || '-'), reg, 8, 225).slice(0, 3);
          const h = Math.max(a.length, b.length) * 10.5 + 3;
          need(h);
          a.forEach((ln, k) => page.drawText(ln, { x: X + 6, y: y - k * 10.5, size: 8.5, font: reg, color: INK }));
          page.drawText(LABEL[i.status], { x: X + 220, y, size: 8, font: bold, color: { complete: OK, review: WARN, missing: BAD }[i.status] });
          b.forEach((ln, k) => page.drawText(ln, { x: X + 284, y: y - k * 10.5, size: 8, font: reg, color: GREY }));
          y -= h;
        });
        y -= 7;
      });
      need(16);
      page.drawText('Dihasilkan di perangkat lokal oleh QithLab RM (qithlab.my.id). Tidak ada data pasien yang dikirim ke server.', { x: X, y, size: 7.5, font: reg, color: GREY });
      download(`laporan-berkas-rm-${today()}.pdf`, await out.save(), 'application/pdf');
      toast('Laporan PDF disimpan.');
    } catch (err) {
      toast('Gagal membuat laporan PDF: ' + err.message, 'error');
    } finally { btn.disabled = false; }
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.className = 'sr';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) {}
    ta.remove();
    return ok;
  }

  // ---------- Bersihkan memori ----------
  function wipe(silent) {
    ++session;
    stopOcr();
    pdf = null;
    if (pdfPort) { pdfPort.terminate(); pdfPort = pdfWorker = null; } // seluruh RAM mesin PDF dilepas
    cur = null;
    batch = [];
    textDirty = false;
    Object.assign(view, { focus: null, ttdDoc: null, zoomDoc: null, splitPage: 1, zoomPage: 1, split: false });
    closeDialog('rmPdfZoomModal');
    closeDialog('rmTextModal');
    clearStrip();
    blank($('rmPdfZoomCanvas'));
    setSplit(false);
    ['rmTextInput', 'rmQuickNoteInput', 'rmPageSearchInput', 'rmFileInput', 'rmTextModalBody'].forEach((id) => { $(id).value = ''; });
    ['rmQuickPatientStrip', 'rmBatchTbody', 'rmBatchStats', 'rmBundleMap', 'rmDocsGrid', 'rmChecklistContainer', 'rmAnomalyList', 'rmPageSearchResults', 'rmTtdDocSelect', 'rmToastHost'].forEach((id) => { $(id).innerHTML = ''; });
    ['rmTtdDetailText', 'rmTtdMetricText', 'rmBatchMeta', 'rmPdfPageInfo', 'rmPageSearchMeta', 'rmSplitPageLabel', 'rmPdfZoomTitle', 'rmPdfZoomStatus', 'rmSummaryLine'].forEach((id) => setText(id, ''));
    $('rmTtdCropImg').removeAttribute('src');
    $('rmResultArea').hidden = $('rmBatchArea').hidden = true;
    progress('', null);
    updateCharMeta();
    showInput(true);
    if (!silent) toast('Semua data pasien sudah dihapus dari memori browser.');
  }

  // ---------- Item kustom ----------
  const CUSTOM_KEY = 'qithlab_rm_custom_rules_v2';
  try { const v = JSON.parse(store.get(CUSTOM_KEY) || '[]'); if (Array.isArray(v)) customRules = v.filter((r) => r && r.id && r.label); } catch (_) {}
  function renderCustom() {
    setText('rmCustomCountBadge', customRules.length);
    $('rmCustomRulesList').innerHTML = customRules.map((r) => `<li><span><b>${esc(r.label)}</b> di ${esc(shortName(r.docType))}</span><button type="button" data-del-custom="${esc(r.id)}" aria-label="Hapus ${esc(r.label)}">${icon('x')}</button></li>`).join('')
      || '<li class="none">Belum ada item kustom.</li>';
  }
  function saveCustom() { store.set(CUSTOM_KEY, JSON.stringify(customRules)); renderCustom(); reevaluate(); }

  // ---------- Contoh (data sintetis) ----------
  const SAMPLE = `--- HALAMAN 1: IDENTITAS PASIEN & GENERAL CONSENT ---
No. RM: 00-48-21-90
Nama Pasien: Budi Santoso (Contoh)
Tanggal Lahir: 14 Mei 1986 (40 tahun)
Jenis Kelamin: Laki-laki
Tanda Tangan Pasien/Keluarga: Budi Santoso (paraf)

--- HALAMAN 2: FORMULIR TRIASE IGD ---
No. RM: 00-48-21-90
Nama Pasien: Budi Santoso (Contoh)
Jam Datang: 08/12/2026 09:15 WIB
Prioritas Triase: Kuning (ATS 3)
Keluhan Utama: Demam tinggi 4 hari disertai nyeri ulu hati dan mual.
Tanda Vital: TD 120/80 mmHg, Nadi 88 x/mnt, Suhu 38,1 C, RR 20 x/mnt, SpO2 98%
Petugas Triase: Ns. Rina Kartika
Tanda Tangan: Rina K. (paraf)

--- HALAMAN 3: ASESMEN AWAL MEDIS ---
No. RM: 00-48-21-90
Nama Pasien: Budi Santoso (Contoh)
Keluhan Utama: Demam 4 hari, mual, nyeri epigastrium.
Riwayat Alergi: Tidak ada alergi obat maupun makanan
Tanda Vital: TD 120/80 mmHg, Nadi 86 x/mnt, Suhu 37,8 C, RR 20 x/mnt
Diagnosis Kerja: Obs. Febris H-4 susp. DHF
Rencana Terapi: IVFD RL 20 tpm, Paracetamol 500 mg, Omeprazole 20 mg, cek DL
Dokter Pemeriksa: dr. Andi Wijaya
Tanda Tangan:

--- HALAMAN 4: RESUME MEDIS IGD ---
No. RM: 00-48-21-90
Nama Pasien: Budi Santoso (Contoh)
Tanggal Masuk: 08/12/2026
Tanggal Keluar: 08/12/2026
Diagnosis Utama: Demam Berdarah Dengue Grade I (A91)
Terapi: IVFD RL 20 tpm, Paracetamol 500 mg 3x1 tab
Kondisi Saat Pulang: Dirawat inap di bangsal penyakit dalam
Rencana Kontrol: -
DPJP: dr. Andi Wijaya, Sp.PD
Tanda Tangan:`;
  function loadSample() {
    ++session;
    stopOcr();
    batch = [];
    $('rmFormType').value = 'igd';
    renderFolderTabs();
    const pages = segmentRawTextToPages(SAMPLE);
    const rec = newRecord({ fileName: 'Contoh bundel RM IGD', text: SAMPLE, pages, numPages: pages.length });
    evaluate(rec);
    activate(rec, null);
    toast('Contoh dimuat. Datanya fiktif.');
  }

  // ---------- Pemasangan tombol ----------
  const pair = (s) => { const i = s.lastIndexOf(':'); return [s.slice(0, i), Number(s.slice(i + 1)) || 1]; };

  // Satu pendengar klik untuk semua isi yang digambar ulang
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button[data-rm-set],button[data-doc-card],button[data-map],button[data-jump-page],button[data-doc-pick-ttd],button[data-search-jump],button[data-open-page],button[data-mark-required],button[data-unmark-required],button[data-rm-filter],button[data-batch-open],button[data-del-custom]');
    if (!el) return;
    const d = el.dataset;
    if (d.rmSet) {
      const [docId, ...rest] = d.rmSet.split(':');
      const st = rest.pop();
      setItem(docId, rest.join(':'), st);
    } else if (d.docCard) setFocus(d.docCard, (cur.evaluations.find((x) => x.docId === d.docCard) || { pageNums: [] }).pageNums[0]);
    else if (d.map) { if (RM_DOC_MAP[d.map]) setFocus(d.map, Number(d.page)); else { view.zoomDoc = null; openZoom(Number(d.page) || 1); } }
    else if (d.jumpPage) { const [id, p] = pair(d.jumpPage); view.zoomDoc = (RM_DOC_MAP[id] || {}).needsTtd ? id : null; openZoom(p); }
    else if (d.docPickTtd) { const [id, p] = pair(d.docPickTtd); view.zoomDoc = view.ttdDoc = id; openZoom(p, true); }
    else if (d.searchJump) {
      const [id, p] = pair(d.searchJump);
      if (pdf) { view.zoomDoc = null; openZoom(p); } else if (RM_DOC_MAP[id] && view.focus !== id) setFocus(id);
    } else if (d.openPage) { view.zoomDoc = null; openZoom(Number(d.openPage)); }
    else if (d.markRequired) { cur.required[d.markRequired] = true; evaluate(cur); renderAll(); toast(`${shortName(d.markRequired)} diwajibkan untuk pasien ini.`); }
    else if (d.unmarkRequired) { delete cur.required[d.unmarkRequired]; evaluate(cur); renderAll(); }
    else if (d.rmFilter) { view.filter = d.rmFilter; view.focus = null; renderChecklist(); renderDocs(); renderMap(); }
    else if (d.batchOpen) openRecord(Number(d.batchOpen));
    else if (d.delCustom) { customRules = customRules.filter((r) => r.id !== d.delCustom); saveCustom(); }
  });
  document.addEventListener('change', (e) => {
    const d = e.target.dataset;
    if (d.batchCheck) { batch[Number(d.batchCheck)].checkedDone = e.target.checked; renderBatch(); const c = document.querySelector(`[data-batch-check="${d.batchCheck}"]`); if (c) c.focus(); }
    else if (d.pageType) setPageType(Number(d.pageType), e.target.value);
  });
  // Isi pilihan jenis berkas baru dibuat saat disentuh (300 halaman x 11 pilihan itu berat)
  const fillTypes = (e) => {
    const s = e.target;
    if (!s.dataset || !s.dataset.pageType || s.options.length > 1) return;
    const v = s.value;
    s.innerHTML = RM_DOC_TYPES.map((t) => `<option value="${t.id}">${esc(t.shortName)}</option>`).join('') + '<option value="lainnya">Lainnya</option>';
    s.value = v;
  };
  $('rmPdfPreviewStrip').addEventListener('pointerdown', fillTypes);
  $('rmPdfPreviewStrip').addEventListener('focusin', fillTypes);

  on('rmFileInput', 'change', (e) => { const f = Array.from(e.target.files); e.target.value = ''; if (f.length) openFiles(f); });
  const face = $('rmDropzone');
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  // Berlaku di seluruh halaman: tanpa ini, PDF yang jatuh di luar kotak membuat browser pindah halaman dan data hilang.
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; face.classList.add('over'); } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; face.classList.remove('over'); } });
  addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; face.classList.remove('over'); openFiles(e.dataTransfer.files); });

  on('rmTextInput', 'input', () => { textDirty = true; updateCharMeta(); });
  on('btnRmAnalyze', 'click', analyzeText);
  on('rmFormType', 'change', () => { view.focus = null; renderFolderTabs(); reevaluate(); });
  on('btnRmSample', 'click', loadSample);
  on('btnRmToggleInputPanel', 'click', () => { const open = $('rmInputPanelWrap').hidden; showInput(open); if (open) scrollTo({ top: 0 }); });
  on('btnRmReset', 'click', () => wipe(false));
  on('btnRmRunOcr', 'click', runOcr);

  on('btnRmSortIssues', 'click', (e) => { view.issuesFirst = !view.issuesFirst; press(e.currentTarget, view.issuesFirst); renderDocs(); });
  on('btnRmHideComplete', 'click', (e) => { view.hideDone = !view.hideDone; press(e.currentTarget, view.hideDone); renderDocs(); });
  on('btnRmPreviewIssuesOnly', 'click', (e) => { view.previewIssues = !view.previewIssues; press(e.currentTarget, view.previewIssues); filterStrip(); });
  on('btnRmClearDocFocus', 'click', () => { if (view.focus) setFocus(view.focus); });
  let searchTimer = 0;
  on('rmPageSearchInput', 'input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderSearch, 120); });
  on('rmQuickNoteInput', 'input', (e) => { if (cur) cur.note = e.target.value; });

  on('rmTtdDocSelect', 'change', (e) => { view.ttdDoc = e.target.value; renderTtd(); });
  on('btnRmConfirmTtdYes', 'click', () => confirmTtd('complete', 'Dilihat petugas: tanda tangan ada.'));
  on('btnRmConfirmTtdNo', 'click', () => confirmTtd('missing', 'Dilihat petugas: belum ada tanda tangan.'));
  on('btnRmOpenTtdPicker', 'click', () => {
    if (!pdf) { toast('Buka PDF terlebih dahulu untuk memilih area TTD.'); return; }
    view.zoomDoc = view.ttdDoc;
    openZoom((cur.sigMap[view.ttdDoc] || {}).pageNum || pdf.numPages, true);
  });

  on('btnRmSplitView', 'click', () => setSplit(!view.split));
  on('btnRmSplitClose', 'click', () => setSplit(false));
  on('btnRmSplitPrev', 'click', () => paintSplit(view.splitPage - 1));
  on('btnRmSplitNext', 'click', () => paintSplit(view.splitPage + 1));
  on('btnRmSplitRotate', 'click', () => rotate(view.splitPage, paintSplit));
  on('btnRmZoomPrev', 'click', () => zoomStep(-1));
  on('btnRmZoomNext', 'click', () => zoomStep(1));
  on('btnRmZoomRotate', 'click', () => rotate(view.zoomPage, openZoom));
  on('btnRmCloseZoom', 'click', () => closeDialog('rmPdfZoomModal'));
  on('btnRmCloseTextModal', 'click', () => closeDialog('rmTextModal'));
  on('btnRmSelectAllTextModal', 'click', () => { $('rmTextModalBody').focus(); $('rmTextModalBody').select(); });
  ['rmPdfZoomModal', 'rmTextModal'].forEach((id) => {
    on(id, 'click', (e) => { if (e.target === e.currentTarget) closeDialog(id); });
    on(id, 'close', () => { document.body.appendChild($('rmToastHost')); if (id === 'rmTextModal') $('rmTextModalBody').value = ''; else { blank($('rmPdfZoomCanvas')); zoomBase = null; } });
  });
  on('rmPdfZoomModal', 'keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); zoomStep(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); zoomStep(1); }
  });

  on('btnRmBatchPrev', 'click', () => openRecord(batch.indexOf(cur) - 1));
  on('btnRmBatchNext', 'click', () => openRecord(batch.indexOf(cur) + 1));
  on('btnRmBatchMarkNext', 'click', () => {
    const i = batch.indexOf(cur);
    if (i < 0) return;
    cur.checkedDone = true;
    if (i < batch.length - 1) openRecord(i + 1);
    else { renderBatch(); toast(batch.every((r) => r.checkedDone) ? 'Semua pasien di batch ini sudah dicek.' : 'Ini pasien terakhir, tetapi masih ada yang belum ditandai dicek.'); }
  });
  on('btnRmExportBatchCsv', 'click', exportBatchCsv);
  on('btnRmExportCsv', 'click', exportCsv);
  on('btnRmExportPdf', 'click', exportPdf);
  on('btnRmCopyReport', 'click', async () => {
    const t = summaryText();
    if (await copyText(t)) toast('Ringkasan disalin.');
    else { $('rmTextModalBody').value = t; openDialog('rmTextModal'); }
  });

  $('rmCustomDocType').innerHTML = RM_DOC_TYPES.map((t) => `<option value="${t.id}"${t.id === 'resume_medis' ? ' selected' : ''}>${esc(t.shortName)}</option>`).join('');
  const toggleCustom = (open) => { $('rmCustomRulesPanel').hidden = !open; $('btnRmToggleCustom').setAttribute('aria-expanded', String(open)); if (open) $('rmCustomLabel').focus(); };
  on('btnRmToggleCustom', 'click', () => toggleCustom($('rmCustomRulesPanel').hidden));
  on('btnRmCloseCustom', 'click', () => toggleCustom(false));
  on('rmCustomForm', 'submit', (e) => {
    e.preventDefault();
    const label = $('rmCustomLabel').value.trim();
    if (!label) { toast('Isi nama elemennya dulu.', 'error'); $('rmCustomLabel').focus(); return; }
    customRules.push({ id: 'custom_' + Date.now(), label, keywords: $('rmCustomKeywords').value.trim() || label, docType: $('rmCustomDocType').value });
    $('rmCustomLabel').value = $('rmCustomKeywords').value = '';
    saveCustom();
  });

  function applyTheme(mode) {
    document.documentElement.dataset.theme = mode;
    $('themeToggleIcon').setAttribute('href', mode === 'dark' ? '#i-sun' : '#i-moon');
    setText('themeToggleLabel', mode === 'dark' ? 'Tema terang' : 'Tema gelap');
  }
  applyTheme(document.documentElement.dataset.theme || 'light');
  on('btnThemeToggle', 'click', () => { const m = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; applyTheme(m); store.set('qithlab_rm_theme', m); });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
  let installPrompt = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('btnInstallPwa').hidden = false; });
  on('btnInstallPwa', 'click', async () => { if (!installPrompt) return; installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('btnInstallPwa').hidden = true; });

  addEventListener('pagehide', () => wipe(true));

  renderCustom();
  renderFolderTabs();
  updateCharMeta();
  // Mesin PDF disiapkan saat browser senggang, jadi file pertama langsung diproses
  (window.requestIdleCallback || ((f) => setTimeout(f, 600)))(() => pdfEngine().catch(() => {}));
})();
