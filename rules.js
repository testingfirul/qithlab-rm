// QithLab RM: aturan pemeriksaan kelengkapan berkas.
// File ini murni logika (tanpa tampilan dan tanpa jaringan). Untuk menambah atau mengubah
// elemen wajib, cari RM_DOC_TYPES; untuk mengubah isi paket layanan, cari RM_PACKAGES.
const RM = (() => {
const PLACEHOLDER_RE = /^(\s*[-–—_=.*•:/\\|]*\s*|\s*(n\/a|na|tidak\s+ada\s+data|kosong|belum\s+diisi|tbd|xxx|\.{2,})\s*)$/i;
const NEXT_LABEL_RE = /^(no\.?\s*rm|no\.?\s*sep|nama|tgl|tanggal|umur|usia|jenis\s+kelamin|alamat|nik|keluhan|anamnesis|pemeriksaan|tanda\s+vital|diagnosis|diagnosa|icd|terapi|obat|tindakan|alergi|edukasi|kondisi|dokter|dpjp|tanda\s+tangan|ttd)\b/i;

function cleanVal(val) {
  return (val || '').replace(/\s+/g, ' ').trim();
}

function escapeHtmlSafe(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// No. RM ditulis 004821, 00-48-21, atau 00.48.21: hitung digitnya, bukan digit yang menempel.
function hasRmNumber(v) {
  return /\d(?:[-.\s]?\d){2,}/.test(v);
}

function isMeaningfulValue(val, allowSingleChar = false) {
  const v = cleanVal(val);
  if (!v || (!allowSingleChar && v.length < 2)) return false;
  if (PLACEHOLDER_RE.test(v)) return false;
  if (NEXT_LABEL_RE.test(v) && v.includes(':')) return false;
  return true;
}

function findLabeledField(lines, labelRegex, valueValidator, allowSingleChar = false) {
  let labelOnlyHit = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(labelRegex);
    if (!m) continue;
    const rest = line.slice(m.index + m[0].length);
    const afterRaw = rest.replace(/^[\s:=\-–—]+/, '').trim();
    // "Tanggal Keluar: -" berarti sengaja dikosongkan, jadi baris berikutnya bukan isiannya.
    const dashOnly = !afterRaw && /[-–—]/.test(rest);
    let candidate = afterRaw;
    if (!candidate && !dashOnly && i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      if (nextLine && !NEXT_LABEL_RE.test(nextLine)) {
        candidate = nextLine;
      }
    }
    if (isMeaningfulValue(candidate, allowSingleChar)) {
      if (!valueValidator || valueValidator(candidate)) {
        return { status: 'complete', evidence: cleanVal(line).slice(0, 120), note: '' };
      }
      labelOnlyHit = { status: 'review', evidence: cleanVal(line).slice(0, 120), note: 'Label ditemukan, namun format isian perlu dicek ulang.' };
    } else if (!labelOnlyHit) {
      labelOnlyHit = { status: 'review', evidence: cleanVal(line).slice(0, 120), note: 'Label kolom ada, tetapi isian tampak kosong atau hanya strip.' };
    }
  }
  return labelOnlyHit || { status: 'missing', evidence: '', note: 'Elemen wajib belum terdeteksi di berkas ini.' };
}

const MONTH_MAP = {
  jan: 0, januari: 0, feb: 1, februari: 1, mar: 2, maret: 2, apr: 3, april: 3,
  mei: 4, may: 4, jun: 5, juni: 5, jul: 6, juli: 6, agu: 7, ags: 7, agustus: 7, aug: 7,
  sep: 8, september: 8, okt: 9, oktober: 9, oct: 9, nov: 10, november: 10, des: 11, desember: 11, dec: 11
};

function parseIndoDate(str) {
  if (!str) return null;
  let m = str.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/);
  if (m) {
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = str.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = str.match(/\b(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})\b/);
  if (m) {
    const mo = MONTH_MAP[m[2].toLowerCase()];
    if (mo !== undefined) {
      const d = new Date(Number(m[3]), mo, Number(m[1]));
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
}

// Reusable field checkers
function checkIdentitasRingkas(raw, lines) {
  const rm = findLabeledField(lines, /\b(no\.?\s*rm|nomor\s*rekam\s*medis|no\.?\s*rekam\s*medis|norm|mrn)\b/i, hasRmNumber);
  const nama = findLabeledField(lines, /\b(nama\s*pasien|nama\s*lengkap|nama)\b/i, (v) => /[a-zA-Z]{2,}/.test(v) && !/^(dokter|dpjp|perawat|bidan)/i.test(v));
  if (rm.status === 'complete' && nama.status === 'complete') {
    return { status: 'complete', evidence: `${rm.evidence} | ${nama.evidence}`, note: '' };
  }
  if (rm.status === 'complete' || nama.status === 'complete') {
    const miss = rm.status !== 'complete' ? 'No. RM' : 'Nama Pasien';
    return { status: 'review', evidence: rm.evidence || nama.evidence, note: `${miss} belum terbaca di berkas ini.` };
  }
  return { status: 'missing', evidence: '', note: 'Identitas pasien (No. RM & Nama) belum tertulis di berkas ini.' };
}

function checkTtvField(raw) {
  const found = [];
  const td = raw.match(/\b(?:td|tekanan\s*darah|tensi)[\s:=]*(\d{2,3}\s*\/\s*\d{2,3})\s*(?:mmhg)?/i) || raw.match(/\b(\d{2,3}\/\d{2,3})\s*mmhg\b/i);
  const nadi = raw.match(/\b(?:nadi|hr|heart\s*rate|n\b)[\s:=]*(\d{2,3})\s*(?:x\/m|x\/mnt|bpm|kali)?/i);
  const suhu = raw.match(/\b(?:suhu|temp|temperatur|t\b|s\b)[\s:=]*(3[4-9](?:[.,]\d)?|4[0-2](?:[.,]\d)?)\s*(?:°?c|celcius)?/i);
  const rr = raw.match(/\b(?:rr|napas|nafas|respirasi|pernapasan)[\s:=]*(\d{1,2})\s*(?:x\/m|x\/mnt|kali)?/i);
  const spo2 = raw.match(/\b(?:spo2|saturasi)[\s:=]*(\d{2,3})\s*%?/i);
  if (td) found.push(`TD ${td[1]}`);
  if (nadi) found.push(`Nadi ${nadi[1]}`);
  if (suhu) found.push(`Suhu ${suhu[1]}°C`);
  if (rr) found.push(`RR ${rr[1]}`);
  if (spo2) found.push(`SpO2 ${spo2[1]}%`);
  if (found.length >= 3) return { status: 'complete', evidence: found.join(' · '), note: '' };
  if (found.length >= 1) {
    const miss = [!td && 'TD', !nadi && 'Nadi', !suhu && 'Suhu', !rr && 'RR'].filter(Boolean);
    return { status: 'review', evidence: found.join(' · '), note: `Tanda vital baru sebagian. Belum terbaca: ${miss.join(', ')}.` };
  }
  return { status: 'missing', evidence: '', note: 'Belum ditemukan angka Tanda Vital (TD, Nadi, Suhu, RR).' };
}

function checkTtdTulisTangan(raw, lines, sigInfo, roleLabel) {
  if (sigInfo && sigInfo.visualStatus === 'ink_found') {
    return {
      status: 'complete',
      evidence: `Goresan tinta TTD tulis tangan terdeteksi di Hal ${sigInfo.pageNum} (tinta ${(sigInfo.inkRatio * 100).toFixed(1)}%).`,
      note: 'Verifikasi cepat lewat potongan area TTD di panel atas.'
    };
  }
  if (sigInfo && sigInfo.visualStatus === 'ink_borderline') {
    return {
      status: 'review',
      evidence: `Goresan tipis terdeteksi di area TTD Hal ${sigInfo.pageNum} (tinta ${(sigInfo.inkRatio * 100).toFixed(1)}%).`,
      note: 'Cek visual atau klik "Pilih Area TTD" untuk mengarahkan kotak tepat ke tanda tangan.'
    };
  }
  if (sigInfo && sigInfo.visualStatus === 'ink_empty') {
    return {
      status: 'missing',
      evidence: `Area TTD Hal ${sigInfo.pageNum} tampak kosong (tinta ${(sigInfo.inkRatio * 100).toFixed(2)}%).`,
      note: `Belum terlihat goresan tinta TTD ${roleLabel}. Klik "Pilih Area TTD" jika posisi TTD di formulir berbeda.`
    };
  }
  const ttd = findLabeledField(lines, /\b(tanda\s*tangan|ttd|paraf|pengesahan)\b/i);
  if (ttd.status === 'complete') return ttd;
  if (ttd.status === 'review') return { status: 'review', evidence: ttd.evidence, note: `Kolom TTD ${roleLabel} ada; unggah PDF atau cek visual untuk memastikan sudah ditandatangani.` };
  return { status: 'missing', evidence: '', note: `Belum terlihat TTD tulis tangan ${roleLabel}. Unggah PDF untuk cek goresan tinta visual.` };
}

// 10 Separated RM Document Categories (Berkas RM)
const RM_DOC_TYPES = [
  {
    id: 'identitas_sep',
    name: 'Identitas, Pendaftaran & SEP',
    shortName: 'Identitas / SEP',
    color: '#7cc4ff',
    needsTtd: true,
    titleRe: /\b(identitas\s*pasien|ringkasan\s*masuk\s*(?:dan|&)\s*keluar|general\s*consent|persetujuan\s*umum|surat\s*eligibilitas\s*peserta|\bsep\b\s*bpjs|formulir\s*pendaftaran)\b/i,
    bodyKeywords: [/\bno\.?\s*sep\b/i, /\bgeneral\s*consent\b/i, /\bpersetujuan\s*umum\b/i, /\bpenanggung\s*jawab\b/i, /\bkartu\s*bpjs\b/i, /\balamat\b/i, /\bnik\b/i],
    rules: [
      {
        id: 'id_no_rm',
        label: 'Nomor Rekam Medis (No. RM)',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(no\.?\s*rm|nomor\s*rekam\s*medis|no\.?\s*rekam\s*medis|norm|mrn)\b/i, hasRmNumber);
          if (r.status === 'complete') return r;
          const fb = raw.match(/\b(?:rm|mrn)[\s:\-#]*([0-9]{2,4}[-.\s]?[0-9]{2,4}(?:[-.\s]?[0-9]{2,4})?)\b/i);
          return fb ? { status: 'complete', evidence: fb[0], note: '' } : r;
        }
      },
      {
        id: 'id_nama',
        label: 'Nama Lengkap Pasien',
        check: (raw, lines) => findLabeledField(lines, /\b(nama\s*pasien|nama\s*lengkap|nama)\b/i, (v) => /[a-zA-Z]{2,}/.test(v) && !/^(dokter|dpjp|perawat|bidan)/i.test(v))
      },
      {
        id: 'id_ttl_jk',
        label: 'Tanggal Lahir / Umur & Jenis Kelamin',
        check: (raw, lines) => {
          const ttl = findLabeledField(lines, /\b(tanggal\s*lahir|tgl\.?\s*lahir|ttl|dob|umur|usia)\b/i, (v) => /\d/.test(v));
          const jk = findLabeledField(lines, /\b(jenis\s*kelamin|kelamin|j\.?\s*k\.?|sex|gender)\b/i, (v) => /(laki|perempuan|pria|wanita|\bl\b|\bp\b)/i.test(v), true);
          if (ttl.status === 'complete' && jk.status === 'complete') return { status: 'complete', evidence: `${ttl.evidence} | ${jk.evidence}`, note: '' };
          if (ttl.status === 'complete' || jk.status === 'complete') return { status: 'review', evidence: ttl.evidence || jk.evidence, note: ttl.status !== 'complete' ? 'Tanggal lahir/umur belum terbaca.' : 'Jenis kelamin belum terbaca.' };
          return { status: 'missing', evidence: '', note: 'Tanggal lahir/umur & jenis kelamin belum ditemukan.' };
        }
      },
      {
        id: 'id_sep',
        label: 'No. SEP / Kartu BPJS (Khusus Paket BPJS)',
        onlyPackages: ['bpjs'],
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(no\.?\s*sep|nomor\s*sep|sep\s*bpjs|no\.?\s*kartu\s*bpjs|no\.?\s*bpjs|no\.?\s*jkn)\b/i, (v) => /[0-9A-Z]{8,}/i.test(v));
          if (r.status === 'complete') return r;
          const sep = raw.match(/\b\d{4}[Rr]\d{3}\d{4}[Vv]\d{6}\b|\b\d{13}\b/);
          return sep ? { status: 'complete', evidence: `Nomor BPJS/SEP: ${sep[0]}`, note: '' } : r;
        }
      },
      {
        id: 'id_ttd_pasien',
        label: 'TTD Tulis Pasien / Keluarga (General Consent)',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Pasien/Keluarga')
      }
    ]
  },
  {
    id: 'triase',
    name: 'Berkas Triase IGD',
    shortName: 'Triase IGD',
    color: '#ff9a94',
    needsTtd: true,
    titleRe: /\b(formulir\s*triase|lembar\s*triase|triase\s*igd|triage\s*(?:igd|sheet|form|gawat)|pengkajian\s*triase|asses?men\s*triase)\b/i,
    bodyKeywords: [/\b(triase|triage)\b/i, /\b(merah|kuning|hijau|hitam)\b/i, /\b(prioritas\s*[1-4]|ats\s*[1-5]|esi\s*[1-5])\b/i, /\bcara\s*datang\b/i, /\bairway|breathing|circulation\b/i],
    rules: [
      { id: 'tr_identitas', label: 'Identitas Pasien (No. RM & Nama)', check: checkIdentitasRingkas },
      {
        id: 'tr_waktu',
        label: 'Tanggal & Jam Datang / Triase',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(tanggal|tgl|waktu\s*datang|jam\s*datang|jam\s*triase|waktu\s*triase)\b/i, (v) => /\d/.test(v));
          if (r.status === 'complete') return r;
          const dt = raw.match(/\b\d{1,2}[:.]\d{2}\s*(?:wib|wita|wit)?\b/i);
          return dt ? { status: 'complete', evidence: dt[0], note: '' } : r;
        }
      },
      {
        id: 'tr_kategori',
        label: 'Kategori / Prioritas Triase (Merah/Kuning/Hijau/ATS)',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(triase|triage|prioritas|kategori|esi|ats|level\s*triase)\b/i, (v) => /(merah|kuning|hijau|hitam|prioritas|p[1-4]|esi|ats|emergen|urgen|resusitasi)/i.test(v));
          if (r.status === 'complete') return r;
          const m = raw.match(/\b(triase\s*(?:merah|kuning|hijau|hitam)|prioritas\s*[1-4]|ats\s*[1-5]|esi\s*[1-5]|zona\s*(?:merah|kuning|hijau))\b/i);
          return m ? { status: 'complete', evidence: m[0], note: '' } : r;
        }
      },
      {
        id: 'tr_keluhan',
        label: 'Keluhan Utama / Alasan Datang',
        check: (raw, lines) => findLabeledField(lines, /\b(keluhan\s*utama|keluhan|alasan\s*datang|anamnesis\s*singkat)\b/i, (v) => v.length >= 4)
      },
      { id: 'tr_ttv', label: 'Tanda Vital Awal (TD, Nadi, Suhu, RR)', check: (raw) => checkTtvField(raw) },
      {
        id: 'tr_ttd',
        label: 'Nama & TTD Tulis Petugas Triase',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Petugas Triase')
      }
    ]
  },
  {
    id: 'asesmen_medis',
    name: 'Asesmen Awal Medis',
    shortName: 'Asesmen Medis',
    color: '#ffd454',
    needsTtd: true,
    titleRe: /\b(asesmen\s*(?:awal\s*)?medis|asses?ment\s*(?:awal\s*)?medis|pengkajian\s*(?:awal\s*)?medis|pemeriksaan\s*awal\s*dokter|asesmen\s*dokter)\b/i,
    bodyKeywords: [/\banamnesis|keluhan\s*utama\b/i, /\briwayat\s*penyakit\b/i, /\bpemeriksaan\s*fisik\b/i, /\bdiagnosis\s*kerja|diagnosa\s*kerja\b/i, /\brencana\s*terapi|tatalaksana\b/i, /\briwayat\s*alergi\b/i],
    rules: [
      { id: 'am_identitas', label: 'Identitas Pasien (No. RM & Nama)', check: checkIdentitasRingkas },
      {
        id: 'am_anamnesis',
        label: 'Anamnesis / Keluhan Utama & RPS',
        check: (raw, lines) => findLabeledField(lines, /\b(keluhan\s*utama|anamnesis|anamnesa|riwayat\s*penyakit\s*sekarang|rps|subjektif|s\s*:)\b/i, (v) => v.length >= 4)
      },
      {
        id: 'am_alergi',
        label: 'Riwayat Alergi Obat / Makanan',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(riwayat\s*alergi|alergi\s*obat|alergi)\b/i, (v) => /[a-zA-Z]{2,}/.test(v));
          if (r.status === 'complete') return r;
          const noA = raw.match(/\b(tidak\s*ada\s*alergi|alergi\s*disangkal)\b/i);
          return noA ? { status: 'complete', evidence: noA[0], note: '' } : r;
        }
      },
      { id: 'am_ttv', label: 'Pemeriksaan Fisik & Tanda Vital', check: (raw) => checkTtvField(raw) },
      {
        id: 'am_diag',
        label: 'Diagnosis Kerja / Utama',
        check: (raw, lines) => findLabeledField(lines, /\b(diagnosis\s*kerja|diagnosa\s*kerja|diagnosis\s*utama|diagnosa\s*utama|diagnosis|diagnosa|asesmen|a\s*:)\b/i, (v) => /[a-zA-Z]{3,}/.test(v))
      },
      {
        id: 'am_terapi',
        label: 'Rencana Terapi / Tindakan',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(rencana\s*terapi|terapi|tatalaksana|pengobatan|instruksi|plan|p\s*:)\b/i, (v) => v.length >= 4);
          if (r.status === 'complete') return r;
          const med = raw.match(/\b(paracetamol|amoxicillin|omeprazole|infus|rl\s*\d|nacl|ivfd|tab|mg|ml|inj)\b/i);
          return med ? { status: 'complete', evidence: `Terapi terdeteksi (${med[0]})`, note: '' } : r;
        }
      },
      {
        id: 'am_dokter',
        label: 'Nama Terang Dokter Pemeriksa / DPJP',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(dpjp|dokter\s*pemeriksa|dokter\s*penanggung\s*jawab|nama\s*dokter|dokter)\b/i, (v) => /[a-zA-Z]{3,}/.test(v));
          if (r.status === 'complete') return r;
          const doc = raw.match(/\bdrg?\.?\s+[A-Z][a-zA-Z.,\s]{2,40}(?:Sp\.?[A-Za-z.]+)?/);
          return doc ? { status: 'complete', evidence: cleanVal(doc[0]), note: '' } : r;
        }
      },
      {
        id: 'am_ttd',
        label: 'TTD Tulis Tangan Dokter',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Dokter')
      }
    ]
  },
  {
    id: 'asesmen_keperawatan',
    name: 'Asesmen Awal Keperawatan',
    shortName: 'Asesmen Keperawatan',
    color: '#62d8c5',
    needsTtd: true,
    titleRe: /\b(asesmen\s*(?:awal\s*)?keperawatan|asses?ment\s*(?:awal\s*)?keperawatan|pengkajian\s*(?:awal\s*)?keperawatan|asuhan\s*keperawatan|asesmen\s*perawat)\b/i,
    bodyKeywords: [/\brisiko\s*jatuh|morse|humpty\s*dumpty\b/i, /\bskala\s*nyeri|vas\b|flacc|wong\s*baker\b/i, /\bskrining\s*gizi|mst\b/i, /\bdiagnosa\s*keperawatan|sdki|slki|siki\b/i, /\bperawat|ns\.\b/i],
    rules: [
      { id: 'ak_identitas', label: 'Identitas Pasien (No. RM & Nama)', check: checkIdentitasRingkas },
      { id: 'ak_ttv', label: 'Tanda Vital Keperawatan', check: (raw) => checkTtvField(raw) },
      {
        id: 'ak_nyeri_jatuh',
        label: 'Pengkajian Nyeri / Risiko Jatuh / Skrining Gizi',
        check: (raw, lines) => {
          const found = [];
          if (/\b(skala\s*nyeri|nyeri|vas\b|flacc|nrs)\b/i.test(raw)) found.push('Nyeri');
          if (/\b(risiko\s*jatuh|resiko\s*jatuh|morse|humpty\s*dumpty|get\s*up)\b/i.test(raw)) found.push('Risiko Jatuh');
          if (/\b(skrining\s*gizi|nutrisi|berat\s*badan|bb\s*[:=]|mst\b)\b/i.test(raw)) found.push('Gizi/Nutrisi');
          if (found.length >= 2) return { status: 'complete', evidence: `Tercatat: ${found.join(', ')}`, note: '' };
          if (found.length === 1) return { status: 'review', evidence: `Baru tercatat: ${found[0]}`, note: 'Lengkapi skrining Nyeri, Risiko Jatuh, dan Gizi.' };
          return { status: 'missing', evidence: '', note: 'Belum ditemukan pengkajian Nyeri / Risiko Jatuh / Gizi.' };
        }
      },
      {
        id: 'ak_intervensi',
        label: 'Masalah / Diagnosa & Intervensi Keperawatan',
        check: (raw, lines) => findLabeledField(lines, /\b(diagnosa\s*keperawatan|masalah\s*keperawatan|intervensi|implementasi|tindakan\s*keperawatan|rencana\s*keperawatan)\b/i, (v) => v.length >= 4)
      },
      {
        id: 'ak_perawat',
        label: 'Nama Terang Perawat / Bidan',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(perawat|nama\s*perawat|bidan|ppja)\b/i, (v) => /[a-zA-Z]{3,}/.test(v));
          if (r.status === 'complete') return r;
          const ns = raw.match(/\b(?:Ns\.?|Bd\.?)\s+[A-Z][a-zA-Z.,\s]{2,35}/);
          return ns ? { status: 'complete', evidence: cleanVal(ns[0]), note: '' } : r;
        }
      },
      {
        id: 'ak_ttd',
        label: 'TTD Tulis Tangan Perawat',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Perawat')
      }
    ]
  },
  {
    id: 'cppt',
    name: 'CPPT (Catatan Perkembangan / SOAP)',
    shortName: 'CPPT / SOAP',
    color: '#bca6ff',
    needsTtd: true,
    titleRe: /\b(catatan\s*perkembangan\s*pasien\s*terintegrasi|\bcppt\b|catatan\s*perkembangan|lembar\s*soap)\b/i,
    bodyKeywords: [/\bcppt\b/i, /\bsoap\b/i, /\bsubjektif\b|\bs\s*:/i, /\bobjektif\b|\bo\s*:/i, /\binstruksi\s*ppa\b/i, /\bverifikasi\s*dpjp\b/i],
    rules: [
      {
        id: 'cp_tgl',
        label: 'Tanggal & Jam Catatan CPPT',
        check: (raw, lines) => {
          const m = raw.match(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|mei|jun|jul|agu|sep|okt|nov|des)[a-z]*\s+\d{4}\b/i);
          return m ? { status: 'complete', evidence: m[0], note: '' } : { status: 'missing', evidence: '', note: 'Tanggal/jam penulisan CPPT belum terdeteksi.' };
        }
      },
      {
        id: 'cp_soap',
        label: 'Format SOAP Lengkap (S, O, A, P)',
        check: (raw) => {
          const parts = [];
          if (/(?:^|\n|\s)(?:s\s*[:\-]|subjektif)/i.test(raw)) parts.push('S');
          if (/(?:^|\n|\s)(?:o\s*[:\-]|objektif)/i.test(raw)) parts.push('O');
          if (/(?:^|\n|\s)(?:a\s*[:\-]|asesmen|assessment|analisa)/i.test(raw)) parts.push('A');
          if (/(?:^|\n|\s)(?:p\s*[:\-]|plan|perencanaan|instruksi)/i.test(raw)) parts.push('P');
          if (parts.length >= 4) return { status: 'complete', evidence: 'SOAP lengkap (S, O, A, P)', note: '' };
          if (parts.length >= 2) {
            const miss = ['S', 'O', 'A', 'P'].filter((x) => !parts.includes(x));
            return { status: 'review', evidence: `Terdeteksi: ${parts.join(', ')}`, note: `Bagian SOAP yang belum terbaca: ${miss.join(', ')}.` };
          }
          return { status: 'missing', evidence: '', note: 'Format SOAP (S, O, A, P) belum terdeteksi di CPPT.' };
        }
      },
      {
        id: 'cp_ppa',
        label: 'Nama PPA / DPJP & Verifikasi',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(ppa|dpjp|dokter|perawat|verifikasi)\b/i, (v) => /[a-zA-Z]{3,}/.test(v));
          if (r.status === 'complete') return r;
          const doc = raw.match(/\b(?:drg?\.?|Ns\.?)\s+[A-Z][a-zA-Z.,\s]{2,35}/);
          return doc ? { status: 'complete', evidence: cleanVal(doc[0]), note: '' } : r;
        }
      },
      {
        id: 'cp_ttd',
        label: 'TTD / Paraf Tulis Tangan PPA & DPJP',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'PPA/DPJP')
      }
    ]
  },
  {
    id: 'informed_consent',
    name: 'Informed Consent / Persetujuan Tindakan',
    shortName: 'Informed Consent',
    color: '#ffb077',
    needsTtd: true,
    titleRe: /\b(informed\s*consent|persetujuan\s*tindakan|penolakan\s*tindakan|pemberian\s*informasi\s*(?:dan|&)\s*persetujuan)\b/i,
    bodyKeywords: [/\binformed\s*consent\b/i, /\bpersetujuan\s*tindakan\b/i, /\brisiko\s*tindakan|komplikasi\b/i, /\bsaksi\b/i, /\bmenyatakan\s*(?:setuju|menolak)\b/i],
    rules: [
      { id: 'ic_identitas', label: 'Identitas Pasien / Wali', check: checkIdentitasRingkas },
      {
        id: 'ic_tindakan',
        label: 'Jenis Tindakan & Informasi Risiko',
        check: (raw, lines) => findLabeledField(lines, /\b(jenis\s*tindakan|tindakan\s*kedokteran|nama\s*tindakan|risiko|komplikasi|indikasi)\b/i, (v) => v.length >= 3)
      },
      {
        id: 'ic_pernyataan',
        label: 'Pernyataan Setuju / Menolak',
        check: (raw) => {
          const m = raw.match(/\b(setuju|menyetujui|menolak|penolakan|persetujuan)\b/i);
          return m ? { status: 'complete', evidence: m[0], note: '' } : { status: 'missing', evidence: '', note: 'Pernyataan persetujuan/penolakan belum terbaca.' };
        }
      },
      {
        id: 'ic_ttd',
        label: 'TTD Tulis Dokter & Pasien/Keluarga',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Dokter & Pasien')
      }
    ]
  },
  {
    id: 'penunjang',
    name: 'Hasil Pemeriksaan Penunjang (Lab / Rad / EKG)',
    shortName: 'Penunjang (Lab/Rad)',
    color: '#93b4ff',
    needsTtd: false,
    titleRe: /\b(hasil\s*(?:pemeriksaan\s*)?laboratorium|instalasi\s*laboratorium|hasil\s*(?:pemeriksaan\s*)?radiologi|instalasi\s*radiologi|hasil\s*penunjang|laporan\s*usg|laporan\s*ekg|patologi\s*klinik)\b/i,
    bodyKeywords: [/\bhemoglobin|\bhb\b|leukosit|trombosit|hematokrit\b/i, /\bradiologi|rontgen|thorax|ct\s*scan|\busg\b/i, /\bnilai\s*rujukan|satuan\b/i, /\bkesan\s*:/i, /\bekg\b|elektrokardiografi/i],
    rules: [
      { id: 'pn_identitas', label: 'Identitas Pasien di Lembar Hasil', check: checkIdentitasRingkas },
      {
        id: 'pn_hasil',
        label: 'Hasil / Nilai Pemeriksaan atau Kesan Radiologi',
        check: (raw, lines) => {
          const lab = raw.match(/\b(hb\s*[:=]?\s*\d|hemoglobin|leukosit|trombosit|gds|ureum|kreatinin|kesan\s*[:]|thorax|usg|ekg|ct\s*scan)\b/i);
          return lab ? { status: 'complete', evidence: `Hasil penunjang terdeteksi (${lab[0]})`, note: '' } : findLabeledField(lines, /\b(hasil|kesan|kesimpulan|pemeriksaan)\b/i, (v) => v.length >= 3);
        }
      },
      {
        id: 'pn_tgl',
        label: 'Tanggal Pemeriksaan / Validasi',
        check: (raw) => {
          const m = raw.match(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|mei|jun|jul|agu|sep|okt|nov|des)[a-z]*\s+\d{4}\b/i);
          return m ? { status: 'complete', evidence: m[0], note: '' } : { status: 'missing', evidence: '', note: 'Tanggal hasil penunjang belum terbaca.' };
        }
      }
    ]
  },
  {
    id: 'tindakan_op',
    name: 'Laporan Tindakan / Operasi',
    shortName: 'Laporan Tindakan/Op',
    color: '#dcb573',
    needsTtd: true,
    titleRe: /\b(laporan\s*operasi|laporan\s*pembedahan|laporan\s*tindakan|catatan\s*anestesi|laporan\s*persalinan)\b/i,
    bodyKeywords: [/\bdiagnosa\s*pra\s*bedah|pasca\s*bedah\b/i, /\boperator|ahli\s*bedah|anestesi\b/i, /\bjam\s*mulai|jam\s*selesai\b/i, /\bjaringan\s*yang\s*dieksisi\b/i],
    rules: [
      { id: 'op_identitas', label: 'Identitas Pasien', check: checkIdentitasRingkas },
      {
        id: 'op_jenis',
        label: 'Nama Tindakan / Operasi & Kode ICD-9-CM',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(nama\s*operasi|jenis\s*operasi|nama\s*tindakan|jenis\s*tindakan|prosedur|icd[\s-]*9)\b/i, (v) => v.length >= 3);
          return r;
        }
      },
      {
        id: 'op_operator',
        label: 'Nama Operator / Dokter Pelaksana',
        check: (raw, lines) => findLabeledField(lines, /\b(operator|dokter\s*bedah|dokter\s*pelaksana|dpjp|anestesi)\b/i, (v) => /[a-zA-Z]{3,}/.test(v))
      },
      {
        id: 'op_ttd',
        label: 'TTD Tulis Operator',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Operator')
      }
    ]
  },
  {
    id: 'edukasi',
    name: 'Formulir Edukasi Pasien & Keluarga',
    shortName: 'Edukasi Pasien',
    color: '#f2a9de',
    needsTtd: true,
    titleRe: /\b(formulir\s*edukasi|catatan\s*edukasi|edukasi\s*pasien\s*(?:dan|&)\s*keluarga|pemberian\s*informasi\s*(?:dan|&)\s*edukasi|lembar\s*edukasi)\b/i,
    bodyKeywords: [/\bmateri\s*edukasi\b/i, /\bmetode\s*edukasi\b/i, /\bevaluasi\s*(?:edukasi|pemahaman)\b/i, /\bpenerima\s*edukasi\b/i, /\bverifikasi\s*pemahaman\b/i],
    rules: [
      { id: 'ed_identitas', label: 'Identitas Pasien', check: checkIdentitasRingkas },
      {
        id: 'ed_materi',
        label: 'Materi Edukasi (Penyakit / Obat / Diet / Kontrol)',
        check: (raw, lines) => findLabeledField(lines, /\b(materi\s*edukasi|topik\s*edukasi|edukasi|penjelasan|anjuran)\b/i, (v) => v.length >= 4)
      },
      {
        id: 'ed_ttd',
        label: 'TTD Tulis Pemberi & Penerima Edukasi',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'Pemberi/Penerima Edukasi')
      }
    ]
  },
  {
    id: 'resume_medis',
    name: 'Resume Medis / Ringkasan Pulang',
    shortName: 'Resume Medis',
    color: '#8bdb8f',
    needsTtd: true,
    titleRe: /\b(resume\s*medis|ringkasan\s*pulang|ringkasan\s*pasien\s*pulang|discharge\s*summary|resume\s*rawat|resume\s*igd)\b/i,
    bodyKeywords: [/\btanggal\s*keluar|tgl\.?\s*keluar|krs\b/i, /\bdiagnosis\s*akhir|diagnosa\s*akhir|diagnosis\s*utama\b/i, /\bkondisi\s*(?:saat\s*)?pulang|keadaan\s*pulang\b/i, /\bobat\s*pulang|rencana\s*kontrol\b/i, /\bicd[\s-]*10\b/i],
    rules: [
      { id: 'rs_identitas', label: 'Identitas Pasien (No. RM & Nama)', check: checkIdentitasRingkas },
      {
        id: 'rs_tgl',
        label: 'Tanggal Masuk (MRS) & Tanggal Keluar (KRS)',
        check: (raw, lines) => {
          const masuk = findLabeledField(lines, /\b(tanggal\s*masuk|tgl\.?\s*masuk|mrs|tanggal\s*periksa)\b/i, (v) => /\d/.test(v));
          const keluar = findLabeledField(lines, /\b(tanggal\s*keluar|tgl\.?\s*keluar|tanggal\s*pulang|tgl\.?\s*pulang|krs)\b/i, (v) => /\d/.test(v));
          if (masuk.status === 'complete' && keluar.status === 'complete') return { status: 'complete', evidence: `${masuk.evidence} | ${keluar.evidence}`, note: '' };
          if (masuk.status === 'complete' || keluar.status === 'complete') {
            const miss = masuk.status !== 'complete' ? 'Tanggal Masuk' : 'Tanggal Keluar/Pulang';
            return { status: 'review', evidence: masuk.evidence || keluar.evidence, note: `${miss} belum terbaca di Resume Medis.` };
          }
          return { status: 'missing', evidence: '', note: 'Tanggal Masuk dan Tanggal Keluar belum ditemukan.' };
        }
      },
      {
        id: 'rs_diag_icd',
        label: 'Diagnosis Utama & Kode ICD-10',
        check: (raw, lines) => {
          const diag = findLabeledField(lines, /\b(diagnosis\s*utama|diagnosa\s*utama|diagnosis\s*akhir|diagnosa\s*akhir|diagnosis|diagnosa)\b/i, (v) => /[a-zA-Z]{3,}/.test(v));
          const icdMatches = [];
          for (const line of lines) {
            const isCtx = /(icd|diagnos|kode|\([A-TV-Z]\d{2})/i.test(line);
            const re = /\b([A-TV-Z][0-9]{2}(?:\.[0-9A-Z]{1,4})?)\b/g;
            let m;
            while ((m = re.exec(line)) !== null) {
              if ((isCtx || m[1].includes('.')) && !icdMatches.includes(m[1])) icdMatches.push(m[1]);
            }
          }
          if (diag.status === 'complete' && icdMatches.length > 0) {
            return { status: 'complete', evidence: `${diag.evidence} · ICD-10: ${icdMatches.slice(0, 4).join(', ')}`, note: '' };
          }
          if (diag.status === 'complete') {
            return { status: 'review', evidence: diag.evidence, note: 'Diagnosis ada, tetapi kode ICD-10 belum tercantum.' };
          }
          return { status: 'missing', evidence: '', note: 'Diagnosis Utama & kode ICD-10 belum ditemukan.' };
        }
      },
      {
        id: 'rs_icd9',
        label: 'Kode Tindakan ICD-9-CM (Klaim BPJS)',
        onlyPackages: ['bpjs'],
        check: (raw, lines) => {
          const codes = [];
          for (const line of lines) {
            if (/(icd[\s-]*9|prosedur|tindakan|operasi|kode|rontgen|usg|ekg|radiologi|penunjang|transfusi|\(\d{2}\.\d{1,2}\))/i.test(line)) {
              const re = /\b(\d{2}\.\d{1,2})\b/g;
              let m;
              while ((m = re.exec(line)) !== null) {
                if (!codes.includes(m[1])) codes.push(m[1]);
              }
            }
          }
          if (codes.length) return { status: 'complete', evidence: `ICD-9-CM: ${codes.slice(0, 5).join(', ')}`, note: '' };
          const proc = raw.match(/\b(operasi|bedah|sectio|appendektomi|debridement|jahit\s*luka|usg|ekg|rontgen|ct\s*scan|transfusi)\b/i);
          if (proc) return { status: 'review', evidence: `Tindakan "${proc[0]}" disebut tanpa kode ICD-9-CM`, note: 'Cantumkan kode ICD-9-CM agar tidak pending klaim BPJS.' };
          return { status: 'missing', evidence: '', note: 'Kode ICD-9-CM belum terdeteksi (jika tidak ada tindakan, konfirmasi manual).' };
        }
      },
      {
        id: 'rs_terapi',
        label: 'Terapi / Obat Pulang',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(terapi|obat\s*pulang|pengobatan|tatalaksana|resep)\b/i, (v) => v.length >= 4);
          if (r.status === 'complete') return r;
          const med = raw.match(/\b(paracetamol|amoxicillin|omeprazole|infus|rl\s*\d|nacl|ivfd|tab|mg|ml|syr)\b/i);
          return med ? { status: 'complete', evidence: `Terapi terdeteksi (${med[0]})`, note: '' } : r;
        }
      },
      {
        id: 'rs_kondisi_kontrol',
        label: 'Kondisi Pulang & Rencana Kontrol',
        check: (raw, lines) => {
          const kond = findLabeledField(lines, /\b(kondisi\s*(?:saat\s*)?pulang|keadaan\s*pulang|cara\s*pulang|disposisi|status\s*pulang)\b/i, (v) => v.length >= 3);
          const ktr = findLabeledField(lines, /\b(rencana\s*kontrol|jadwal\s*kontrol|kontrol\s*ulang|instruksi\s*pulang|anjuran)\b/i, (v) => v.length >= 3);
          if (kond.status === 'complete' && ktr.status === 'complete') return { status: 'complete', evidence: `${kond.evidence} | ${ktr.evidence}`, note: '' };
          if (kond.status === 'complete' || ktr.status === 'complete') {
            const miss = kond.status !== 'complete' ? 'Kondisi Pulang' : 'Rencana Kontrol';
            return { status: 'review', evidence: kond.evidence || ktr.evidence, note: `${miss} belum diisi lengkap.` };
          }
          return { status: 'missing', evidence: '', note: 'Kondisi Pulang & Rencana Kontrol belum ditemukan.' };
        }
      },
      {
        id: 'rs_dpjp',
        label: 'Nama Terang DPJP',
        check: (raw, lines) => {
          const r = findLabeledField(lines, /\b(dpjp|dokter\s*penanggung\s*jawab|dokter\s*pemeriksa|nama\s*dokter)\b/i, (v) => /[a-zA-Z]{3,}/.test(v));
          if (r.status === 'complete') return r;
          const doc = raw.match(/\bdrg?\.?\s+[A-Z][a-zA-Z.,\s]{2,40}(?:Sp\.?[A-Za-z.]+)?/);
          return doc ? { status: 'complete', evidence: cleanVal(doc[0]), note: '' } : r;
        }
      },
      {
        id: 'rs_ttd',
        label: 'TTD Tulis Tangan DPJP',
        isTtd: true,
        check: (raw, lines, sigInfo) => checkTtdTulisTangan(raw, lines, sigInfo, 'DPJP')
      }
    ]
  }
];

const RM_DOC_MAP = Object.fromEntries(RM_DOC_TYPES.map((d) => [d.id, d]));

// Package definitions: which berkas are mandatory vs optional
const RM_PACKAGES = {
  ranap: {
    label: 'Paket Rawat Inap',
    required: ['identitas_sep', 'triase', 'asesmen_medis', 'asesmen_keperawatan', 'cppt', 'edukasi', 'resume_medis'],
    optional: ['informed_consent', 'penunjang', 'tindakan_op']
  },
  igd: {
    label: 'Paket IGD / Gawat Darurat',
    required: ['identitas_sep', 'triase', 'asesmen_medis', 'asesmen_keperawatan', 'resume_medis'],
    optional: ['informed_consent', 'penunjang', 'tindakan_op']
  },
  bpjs: {
    label: 'Paket Klaim BPJS / INA-CBGs',
    required: ['identitas_sep', 'asesmen_medis', 'cppt', 'penunjang', 'resume_medis'],
    optional: ['triase', 'informed_consent', 'tindakan_op']
  },
  rajal: {
    label: 'Paket Rawat Jalan / Poliklinik',
    required: ['identitas_sep', 'asesmen_medis', 'resume_medis'],
    optional: ['asesmen_keperawatan', 'penunjang', 'edukasi']
  }
};

// Classify a single page's text into a RM doc type
function classifyPageText(text, prevDocType) {
  const clean = (text || '').trim();
  if (!clean) return prevDocType || 'lainnya';
  const topChunk = clean.split(/\r?\n/).slice(0, 10).join(' ');
  let bestId = null;
  let bestScore = 0;

  for (const doc of RM_DOC_TYPES) {
    let score = 0;
    if (doc.titleRe.test(topChunk)) score += 10;
    else if (doc.titleRe.test(clean)) score += 6;
    for (const kw of doc.bodyKeywords) {
      if (kw.test(clean)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = doc.id;
    }
  }

  if (bestScore >= 6) return bestId;
  if (bestScore >= 4 && !prevDocType) return bestId;
  if (prevDocType && prevDocType !== 'lainnya') return prevDocType;
  return bestScore >= 2 ? bestId : 'lainnya';
}

// Teks tempelan -> daftar halaman. Judul pada penanda "--- HALAMAN 1: RESUME MEDIS ---"
// ikut dipakai untuk mengenali jenis berkas, dan nomor halamannya dipertahankan.
const PAGE_MARK_RE = /^\s*(?:={2,}|-{3,})\s*(?:HALAMAN|PAGE|BERKAS)\b[ \t]*(\d+)?[ \t]*:?[ \t]*(.*?)\s*(?:={2,}|-{3,})?\s*$/i;

function docTypeFromTitle(title) {
  const t = (title || '').trim().toLowerCase();
  if (!t) return null;
  const byName = RM_DOC_TYPES.find((d) => d.name.toLowerCase() === t || d.shortName.toLowerCase() === t);
  if (byName) return byName.id;
  const byTitle = RM_DOC_TYPES.find((d) => d.titleRe.test(t));
  return byTitle ? byTitle.id : null;
}

function segmentRawTextToPages(raw) {
  const text = (raw || '').trim();
  if (!text) return [];
  const chunks = []; // { num, title, text }
  const lines = text.replace(/\f/g, '\n--- HALAMAN ---\n').split(/\r?\n/);
  const hasMarkers = lines.some((ln) => PAGE_MARK_RE.test(ln));
  let buf = [];
  let head = { num: null, title: '' };
  const flush = () => {
    const body = buf.join('\n').trim();
    if (body) chunks.push({ ...head, text: body });
    buf = [];
  };
  for (const ln of lines) {
    if (hasMarkers) {
      const m = ln.match(PAGE_MARK_RE);
      if (m) {
        flush();
        head = { num: m[1] ? Number(m[1]) : null, title: m[2] || '' };
        continue;
      }
    } else {
      const isHeading = ln.length < 95 && RM_DOC_TYPES.some((d) => d.titleRe.test(ln));
      if (isHeading && buf.length >= 3) flush();
    }
    buf.push(ln);
  }
  flush();

  const nums = chunks.map((c) => c.num);
  const useNums = nums.every((n) => n) && new Set(nums).size === nums.length;
  let prevType = null;
  return chunks.map((c, i) => {
    const docType = docTypeFromTitle(c.title) || classifyPageText(c.text, prevType);
    prevType = docType;
    return { pageNum: useNums ? c.num : i + 1, text: c.text, docType };
  });
}

// Logic & Typo Anomaly Checker (across full text)
function detectAnomalies(raw) {
  const anomalies = [];
  const mMatch = raw.match(/\b(?:tanggal\s*masuk|tgl\.?\s*masuk|mrs)\b[^\n]{0,45}/i);
  const kMatch = raw.match(/\b(?:tanggal\s*keluar|tgl\.?\s*keluar|tanggal\s*pulang|tgl\.?\s*pulang|krs)\b[^\n]{0,45}/i);
  if (mMatch && kMatch) {
    const dIn = parseIndoDate(mMatch[0]);
    const dOut = parseIndoDate(kMatch[0]);
    if (dIn && dOut && dOut.getTime() < dIn.getTime()) {
      anomalies.push(`Tanggal Keluar (${cleanVal(kMatch[0]).slice(0, 40)}) lebih awal daripada Tanggal Masuk (${cleanVal(mMatch[0]).slice(0, 40)}).`);
    }
  }
  const tdM = raw.match(/\b(?:td|tekanan\s*darah|tensi)[\s:=]*(\d{2,3})\s*\/\s*(\d{2,3})\b/i);
  if (tdM) {
    const sys = Number(tdM[1]), dia = Number(tdM[2]);
    if (sys <= dia) anomalies.push(`Tekanan Darah tampak terbalik (${sys}/${dia} mmHg).`);
    else if (sys < 50 || sys > 260 || dia < 25 || dia > 160) anomalies.push(`Tekanan Darah di luar rentang wajar (${sys}/${dia} mmHg).`);
  }
  const suhuRaw = raw.match(/\b(?:suhu|temp|temperatur)[\s:=]*(\d{2,4}(?:[.,]\d)?)\s*(?:°?c|celcius)?\b/i);
  if (suhuRaw) {
    const sVal = parseFloat(suhuRaw[1].replace(',', '.'));
    if (sVal > 43 || sVal < 33) anomalies.push(`Nilai Suhu tidak wajar (${suhuRaw[1]}°C) — cek kemungkinan lupa koma desimal.`);
  }
  const spo2M = raw.match(/\b(?:spo2|saturasi)[\s:=]*(\d{2,3})\s*%?/i);
  if (spo2M && Number(spo2M[1]) > 100) anomalies.push(`Nilai SpO2 melebihi 100% (${spo2M[1]}%).`);
  return anomalies;
}

function detectMixedPatientRm(pages) {
  const rmMap = {};
  (pages || []).forEach((pg) => {
    const m = (pg.text || '').match(/\b(?:no\.?\s*rm|nomor\s*rekam\s*medis|no\.?\s*rekam\s*medis|norm|mrn)[\s:=\-#]*([0-9][0-9\-.\s]{3,14}[0-9])/i);
    if (!m) return;
    const norm = m[1].replace(/[^0-9]/g, '');
    if (norm.length < 4) return;
    if (!rmMap[norm]) rmMap[norm] = { display: m[1].trim(), pages: [] };
    rmMap[norm].pages.push(pg.pageNum);
  });
  const keys = Object.keys(rmMap);
  if (keys.length >= 2) {
    const detail = keys.slice(0, 3).map((k) => `${rmMap[k].display} (Hal ${rmMap[k].pages.join(',')})`).join(' vs ');
    return `Terdeteksi ${keys.length} Nomor RM berbeda dalam 1 bundel PDF: ${detail} — cek kemungkinan ada halaman berkas pasien lain yang nyelip.`;
  }
  return null;
}

function detectDuplicateAndBlankPages(pages) {
  const warnings = [];
  const totalChars = (pages || []).reduce((acc, p) => acc + (p.text || '').replace(/\s+/g, '').length, 0);
  const isLikelyScan = (pages || []).length > 0 && totalChars < 30 * pages.length;
  if (!isLikelyScan && (pages || []).length > 1) {
    const blanks = pages.filter((p) => (p.text || '').replace(/\s+/g, '').length <= 5).map((p) => p.pageNum);
    if (blanks.length) warnings.push(`Halaman kosong terdeteksi (Hal ${blanks.join(', ')}) — kemungkinan balik kertas ikut ter-scan.`);
  }
  const seen = new Map();
  const dupPairs = [];
  (pages || []).forEach((p) => {
    const norm = (p.text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm.length < 50) return;
    const key = norm.slice(0, 180) + '|' + norm.slice(-80) + '|' + Math.round(norm.length / 20);
    if (seen.has(key)) dupPairs.push(`Hal ${seen.get(key)} & ${p.pageNum}`);
    else seen.set(key, p.pageNum);
  });
  if (dupPairs.length) warnings.push(`Halaman duplikat / scan ganda terdeteksi (${dupPairs.slice(0, 4).join(', ')}).`);
  return warnings;
}

function extractQuickPatientInfo(pages) {
  const full = (pages || []).map((p) => p.text).join('\n');
  const lines = full.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pickVal = (re) => {
    for (const ln of lines) {
      const m = ln.match(re);
      if (!m) continue;
      const v = ln.slice(m.index + m[0].length).replace(/^[\s:=\-–—]+/, '').trim();
      if (isMeaningfulValue(v)) return cleanVal(v).slice(0, 48);
    }
    return '';
  };
  return {
    noRm: pickVal(/\b(?:no\.?\s*rm|nomor\s*rekam\s*medis|no\.?\s*rekam\s*medis|norm|mrn)\b/i),
    nama: pickVal(/\b(?:nama\s*pasien|nama\s*lengkap)\b/i) || pickVal(/\bnama\b/i),
    tglIn: pickVal(/\b(?:tanggal\s*masuk|tgl\.?\s*masuk|mrs)\b/i),
    tglOut: pickVal(/\b(?:tanggal\s*keluar|tgl\.?\s*keluar|tanggal\s*pulang|tgl\.?\s*pulang|krs)\b/i),
    diag: pickVal(/\b(?:diagnosis\s*utama|diagnosa\s*utama|diagnosis\s*akhir|diagnosis\s*kerja|diagnosis|diagnosa)\b/i),
    dpjp: pickVal(/\b(?:dpjp|dokter\s*penanggung\s*jawab|dokter\s*pemeriksa)\b/i),
    totalPages: (pages || []).length
  };
}

function parseDateTimeIndo(str) {
  if (!str) return null;
  const d = parseIndoDate(str);
  const tm = str.match(/\b(\d{1,2})[:.](\d{2})(?:\s*(?:wib|wita|wit))?\b/i);
  if (!d || !tm) return null;
  const hh = Number(tm[1]), mm = Number(tm[2]);
  if (hh > 23 || mm > 59) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
}

function computeKlcmTimeliness(pages, pkgKey) {
  const allText = (pages || []).map((p) => p.text).join('\n');
  const lines = allText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let dtMasuk = null;
  for (const ln of lines) {
    if (/\b(?:jam\s*datang|waktu\s*datang|tgl\.?\s*masuk|tanggal\s*masuk|mrs)\b/i.test(ln)) {
      dtMasuk = parseDateTimeIndo(ln);
      if (dtMasuk) break;
    }
  }
  const asesmenPages = (pages || []).filter((p) => p.docType === 'asesmen_medis' || p.docType === 'asesmen_keperawatan');
  let dtAsesmen = null;
  for (const pg of asesmenPages) {
    const pLines = (pg.text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const ln of pLines) {
      if (/\b(?:tanggal\s*asesmen|tgl\.?\s*asesmen|jam\s*asesmen|waktu\s*asesmen|tanggal\s*pengkajian|jam\s*pengkajian|tanggal|tgl|pukul|jam)\b/i.test(ln)) {
        dtAsesmen = parseDateTimeIndo(ln);
        if (dtAsesmen) break;
      }
    }
    if (dtAsesmen) break;
  }
  if (!dtMasuk || !dtAsesmen) return null;
  const diffHours = (dtAsesmen.getTime() - dtMasuk.getTime()) / 3600000;
  if (diffHours < -0.5 || diffHours > 720) return null;
  const safeHours = Math.max(0, diffHours);
  const limitHours = pkgKey === 'igd' ? 2 : 24;
  const onTime = safeHours <= limitHours;
  return {
    hours: safeHours, limitHours, onTime,
    label: `KLPCM: ${safeHours.toFixed(1)} jam (${onTime ? '≤' : '>'} ${limitHours} jam · ${onTime ? 'Tepat Waktu' : 'Lewat Batas'})`
  };
}

// manual: { 'docId:itemId': { status, note } } = keputusan petugas, selalu menang atas hasil otomatis.
function evaluatePagesByBerkas(pages, pkgKey, sigMap, optionalOverrides, customRules, manual) {
  const pkg = RM_PACKAGES[pkgKey] || RM_PACKAGES.ranap;
  const orderedIds = [...pkg.required, ...pkg.optional];
  // Include any detected docType not in package list
  pages.forEach((p) => {
    if (p.docType && p.docType !== 'lainnya' && !orderedIds.includes(p.docType)) {
      orderedIds.push(p.docType);
    }
  });

  const evaluations = orderedIds.map((docId) => {
    const def = RM_DOC_MAP[docId];
    if (!def) return null;
    const matchedPages = pages.filter((p) => p.docType === docId);
    const pageNums = matchedPages.map((p) => p.pageNum);
    const isRequired = pkg.required.includes(docId) || !!(optionalOverrides && optionalOverrides[docId]);
    const found = matchedPages.length > 0;
    const combinedText = matchedPages.map((p) => p.text).join('\n\n');
    const lines = combinedText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const sigInfo = sigMap ? sigMap[docId] : null;

    const customForDoc = (customRules || [])
      .filter((cr) => cr.docType === docId)
      .map((cr) => ({
        id: cr.id,
        label: `${cr.label} (Kustom)`,
        check: (raw, lns) => {
          const kws = (cr.keywords || '').split(',').map((k) => k.trim()).filter(Boolean);
          if (!kws.length) return { status: 'missing', evidence: '', note: 'Kata kunci kustom kosong.' };
          const esc = kws.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
          return findLabeledField(lns, new RegExp(`\\b(${esc})\\b`, 'i'));
        }
      }));

    const activeRules = [
      ...def.rules.filter((r) => !r.onlyPackages || r.onlyPackages.includes(pkgKey)),
      ...customForDoc
    ];

    let items = [];
    if (found) {
      items = activeRules.map((rule) => {
        const auto = rule.check(combinedText, lines, sigInfo);
        const hand = manual && manual[`${docId}:${rule.id}`];
        const res = hand ? { status: hand.status, evidence: auto.evidence, note: hand.note != null ? hand.note : auto.note } : auto;
        return {
          id: rule.id,
          label: rule.label,
          isTtd: !!rule.isTtd,
          status: res.status,
          evidence: res.evidence || '',
          note: res.note || '',
          manualOverride: !!hand
        };
      });
    }

    return computeDocSummary({
      docId,
      name: def.name,
      shortName: def.shortName,
      color: def.color,
      needsTtd: def.needsTtd,
      isRequired,
      found,
      pageNums,
      items
    });
  }).filter(Boolean);

  const fullRaw = pages.map((p) => p.text).join('\n\n');
  const anomalies = detectAnomalies(fullRaw);
  const mixedRmWarn = detectMixedPatientRm(pages);
  if (mixedRmWarn) anomalies.unshift(mixedRmWarn);
  detectDuplicateAndBlankPages(pages).forEach((w) => anomalies.push(w));
  const klpcm = computeKlcmTimeliness(pages, pkgKey);
  if (klpcm && !klpcm.onTime) anomalies.push(`Ketepatan Waktu KLPCM: selisih Jam Masuk ke Asesmen Awal terhitung ${klpcm.hours.toFixed(1)} jam (melewati standar ${klpcm.limitHours} jam).`);
  return { evaluations, anomalies };
}

function computeDocSummary(docEval) {
  const totalItems = docEval.items.length;
  const completeItems = docEval.items.filter((i) => i.status === 'complete').length;
  const issueItems = docEval.items.filter((i) => i.status !== 'complete').length;
  const ttdItem = docEval.items.find((i) => i.isTtd);
  const ttdStatus = !docEval.needsTtd ? 'na' : (!docEval.found ? 'missing' : (ttdItem ? ttdItem.status : 'missing'));

  let docStatus = 'optional_absent';
  if (!docEval.found) {
    docStatus = docEval.isRequired ? 'missing_doc' : 'optional_absent';
  } else if (totalItems > 0 && issueItems === 0) {
    docStatus = 'complete';
  } else {
    docStatus = 'incomplete';
  }

  return {
    ...docEval,
    totalItems,
    completeItems,
    issueItems,
    ttdStatus,
    docStatus
  };
}

function formatPageRange(nums) {
  if (!nums || !nums.length) return 'Belum ada';
  const out = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(j - i >= 2 ? `${nums[i]}–${nums[j]}` : nums.slice(i, j + 1).join(', '));
    i = j;
  }
  return `Hal ${out.join(', ')}`;
}

// Skor bundel: satu-satunya tempat menghitungnya (tampilan, batch, dan ekspor memakai ini).
function scoreOf(evaluations) {
  const audited = evaluations.filter((d) => d.isRequired || d.found);
  let total = 0;
  let done = 0;
  audited.forEach((d) => {
    if (!d.found) total += 4;
    else { total += Math.max(1, d.totalItems); done += d.completeItems; }
  });
  const ttdDocs = audited.filter((d) => d.needsTtd);
  return {
    audited,
    pct: total ? Math.round((done / total) * 100) : 0,
    totalDocs: audited.length,
    completeDocs: audited.filter((d) => d.docStatus === 'complete').length,
    incompleteDocs: audited.filter((d) => d.docStatus === 'incomplete').length,
    missingDocs: audited.filter((d) => d.docStatus === 'missing_doc').length,
    issueDocNames: audited.filter((d) => d.docStatus !== 'complete').map((d) => d.shortName),
    ttdDone: ttdDocs.filter((d) => d.ttdStatus === 'complete').length,
    ttdTotal: ttdDocs.length
  };
}

return { RM_DOC_TYPES, RM_DOC_MAP, RM_PACKAGES, cleanVal, escapeHtmlSafe, classifyPageText, segmentRawTextToPages, extractQuickPatientInfo, computeKlcmTimeliness, evaluatePagesByBerkas, computeDocSummary, formatPageRange, scoreOf };
})();
if (typeof module !== 'undefined') module.exports = RM;
