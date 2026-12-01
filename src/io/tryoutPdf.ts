/**
 * The tryout report as a real PDF, made on the phone.
 *
 * Why this exists: an app opened from the iPhone home screen cannot print (the system gives it no
 * print dialog), so "Print, then save as PDF" is a dead end there. This builds the PDF directly and
 * the Share button hands it to Messages, Mail, AirDrop or Files.
 *
 * It shows exactly what the report page shows (reportScope in engine/tryout.ts decides both): only
 * kids somebody marked, only stations somebody scored, every coach's marks side by side and every
 * coach's notes under his own name. It is dressed the same way too: color bar, wordmark or logo,
 * a band in the team color, table heads and each kid's name bar in the team color.
 *
 * Loaded on demand (the PDF library is big), so it is imported with import() from the Board.
 */
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Tryout } from '../engine/types';
import { NOTE_STATION } from '../engine/types';
import { reportScope, reportColors, reportStationName, reportSessionName, kidMarks, wearingOn, fmt, DECISION_LABEL, SCALE_RULE, SPLIT_AT, type BoardRow, type BoardReportOpts } from '../engine/tryout';
import { hexToRgb } from '../engine/brand';

type RGB = [number, number, number];
const INK: RGB = [22, 32, 46];
const MUTED: RGB = [91, 102, 128];
const LINE: RGB = [205, 214, 227];
const SPLIT: RGB = [255, 243, 214];
const WHITE: RGB = [255, 255, 255];
const rgb = (hex: string, fallback: RGB): RGB => (hexToRgb(hex) as RGB | null) ?? fallback;

/**
 * The built-in PDF fonts only know Western European letters. Swap the few typographic characters
 * we use for plain ones and strip accents the font cannot draw, so nothing prints as garbage.
 */
export function pdfSafe(s: string): string {
  return s
    .replace(/[\u2013\u2014\u2212]/g, '-') // dashes and the minus sign
    .replace(/[\u2022\u00b7]/g, '-') // bullet and middle dot
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u0141/g, 'L').replace(/\u0142/g, 'l')
    .replace(/[^\u0000-\u00ff]/g, (ch) => {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return base && /^[\u0000-\u00ff]+$/.test(base) ? base : '?';
    });
}

/** A file name a phone will accept: "Warriors-tryouts-Mon-Nov-23.pdf". */
export function tryoutPdfName(t: Tryout, sessionLabel: string): string {
  const slug = pdfSafe(`${t.name} ${sessionLabel}`).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug || 'tryout-report'}.pdf`;
}

export function buildTryoutPdf(t: Tryout, rows: BoardRow[], opts: BoardReportOpts, compress = true): Uint8Array {
  const { shown, ran, left, anyLean, anyDecision, noteNights, sideways } = reportScope(t, rows);
  const colors = reportColors(opts.brand);
  const brand = colors.b;
  const P = rgb(colors.primary, INK);
  const A = rgb(colors.accent, MUTED);
  const SOFT = rgb(colors.soft, [238, 243, 249]);
  const SOFTER = rgb(colors.softer, [246, 249, 252]);
  const ON_A = rgb(colors.onAccent, WHITE);
  const A_TEXT = rgb(colors.accentText, MUTED);
  const doc = new jsPDF({ unit: 'pt', format: 'letter', orientation: sideways ? 'landscape' : 'portrait', compress });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 36;
  const CW = W - 2 * M;
  const TOP = M + 6; // where a continuation page starts, under its color bar
  const bottom = H - 46;
  let y = 0;

  type TextOpts = { size?: number; bold?: boolean; color?: RGB; space?: number; right?: boolean };
  const widthOf = (s: string, o: TextOpts) => { doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size ?? 10); return doc.getTextWidth(s) + (o.space ?? 0) * Math.max(0, s.length - 1); };
  /** One line of text. With `right`, x is the right edge. */
  const text = (raw: string, x: number, yy: number, o: TextOpts = {}) => {
    const s = pdfSafe(raw);
    const w = widthOf(s, o);
    doc.setTextColor(...(o.color ?? INK));
    doc.text(s, o.right ? x - w : x, yy, o.space ? { charSpace: o.space } : undefined);
    return w;
  };
  const fill = (c: RGB, x: number, yy: number, w: number, h: number, r = 0) => { doc.setFillColor(...c); if (r) doc.roundedRect(x, yy, w, h, r, r, 'F'); else doc.rect(x, yy, w, h, 'F'); };
  const colorBar = () => { fill(P, 0, 0, W, 12); fill(A, 0, 12, W, 4); };
  const newPage = () => { doc.addPage(); colorBar(); y = TOP; };
  const need = (h: number) => { if (y + h > bottom) newPage(); };
  const wrap = (s: string, width: number, o: TextOpts = {}): string[] => { doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size ?? 10); return doc.splitTextToSize(pdfSafe(s), width); };
  /** Wrapped text that moves down the page and onto the next one when it runs out of room. */
  const para = (s: string, x: number, width: number, o: TextOpts & { gap?: number } = {}) => {
    const size = o.size ?? 10;
    for (const line of wrap(s, width, o)) { need(size * 1.35); text(line, x, y + size, o); y += size * 1.35; }
    y += o.gap ?? 0;
  };
  const kidName = (r: BoardRow) => `${r.candidate.number ? `#${r.candidate.number} ` : ''}${r.candidate.name}`;

  // ---- Letterhead -------------------------------------------------------------------------
  colorBar();
  y = 30;
  const headH = 58;
  if (brand?.wordmark) {
    try { doc.addImage(brand.wordmark.src, 'PNG', M, y, headH * brand.wordmark.ratio, headH); } catch { text(brand.name.toUpperCase(), M, y + 36, { size: 22, bold: true, color: P }); }
  } else if (brand) {
    let x = M;
    if (brand.logo && /^data:image\/(png|jpe?g)/i.test(brand.logo)) {
      try { doc.addImage(brand.logo, /^data:image\/png/i.test(brand.logo) ? 'PNG' : 'JPEG', M, y + 4, 50, 50); x = M + 60; } catch { /* a logo the PDF cannot read is left off; the report still prints */ }
    }
    // The name shares the line with the title block: shrink it to fit, then let it take two lines.
    const titleW = widthOf('TRYOUT REPORT', { size: 18, bold: true, space: 2.2 });
    const room = W - M - titleW - 18 - x;
    const name = brand.name.toUpperCase();
    let size = 21;
    while (size > 13 && widthOf(pdfSafe(name), { size, bold: true }) > room) size -= 1;
    const lines = wrap(name, room, { size, bold: true }).slice(0, 2);
    lines.forEach((line, i) => text(line, x, y + (lines.length > 1 ? 26 : 37) + i * (size + 3), { size, bold: true, color: P }));
  }
  text('TRYOUT REPORT', W - M, y + 22, { size: 18, bold: true, color: P, space: 2.2, right: true });
  text(t.name, W - M, y + 38, { size: 11, bold: true, color: A_TEXT, right: true });
  text(`${opts.sessionLabel} - as of ${opts.asOf}`, W - M, y + 52, { size: 9, color: MUTED, right: true });
  y += headH + 12;

  // The band
  fill(P, 0, y, W, 26);
  text(brand?.tagline || brand?.name || 'Tryout report', M, y + 17, { size: 10, bold: true, color: WHITE, space: 0.3 });
  {
    const label = 'COACHES ONLY';
    const w = widthOf(label, { size: 8, bold: true, space: 1.2 }) + 20;
    fill(A, W - M - w, y + 5, w, 16, 8);
    text(label, W - M - w + 10, y + 16, { size: 8, bold: true, color: ON_A, space: 1.2 });
  }
  y += 26 + 16;

  {
    const lead = 'Scored by ';
    const w1 = text(lead, M, y, { size: 10 });
    const who = opts.coaches.join(', ') || 'no one yet';
    const w2 = text(who, M + w1, y, { size: 10, bold: true, color: P });
    text(`  -  ${shown.length} ${shown.length === 1 ? 'kid' : 'kids'}  -  ${ran.length} ${ran.length === 1 ? 'station' : 'stations'}`, M + w1 + w2, y, { size: 10 });
    y += 12;
  }

  // Coaches-only box
  {
    const lines = wrap(`For coaches only. Do not share with families or players. ${SCALE_RULE} Each number in the summary is the average of the coaches who scored it, so higher is better. A shaded box means two coaches were ${SPLIT_AT} or more apart: talk about that one. A dash means that coach did not score it. This is a copy from the time shown above; marks changed after that are only in the app.`, CW - 24, { size: 9.5 });
    const h = lines.length * 12.5 + 12;
    fill(SOFTER, M, y, CW, h);
    fill(A, M, y, 4, h);
    lines.forEach((line, i) => text(line, M + 14, y + 15 + i * 12.5, { size: 9.5 }));
    y += h + 18;
  }

  const heading = (s: string) => {
    need(70);
    text(s.toUpperCase(), M, y + 10, { size: 10, bold: true, color: P, space: 1.8 });
    y += 16;
    fill(A, M, y, CW, 2.2);
    y += 10;
  };
  const cellPad = { top: 5, bottom: 5, left: 7, right: 7 };

  if (!shown.length) {
    para('No marks yet.', M, CW);
  } else {
    // ---- Summary ---------------------------------------------------------------------------
    heading('Summary');
    autoTable(doc, {
      theme: 'plain',
      startY: y,
      margin: { left: M, right: M, top: TOP, bottom: 54 },
      styles: { font: 'helvetica', fontSize: 9.5, cellPadding: cellPad, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.6 } as any, overflow: 'linebreak' },
      headStyles: { fillColor: P, textColor: WHITE, fontStyle: 'bold', fontSize: 8.5, lineWidth: 0 as any },
      alternateRowStyles: { fillColor: SOFTER },
      rowPageBreak: 'avoid',
      willDrawPage: () => { if (doc.getCurrentPageInfo().pageNumber > 1) colorBar(); },
      head: [['Kid', 'Overall', ...ran.map(({ st }) => pdfSafe(st.label)), ...(anyLean ? ['Yes / Maybe / No'] : []), ...(anyDecision ? ['Decision'] : [])]],
      // The kid's name and his overall never wrap; the station columns share what is left.
      columnStyles: { 0: { cellWidth: 'wrap' }, 1: { cellWidth: 'wrap' } },
      body: shown.map((r) => {
        return [
          { content: pdfSafe(kidName(r)), styles: { fontStyle: 'bold' as const } },
          { content: pdfSafe(fmt(r.overall)), styles: { fontStyle: 'bold' as const, textColor: P, fontSize: 11 } },
          ...ran.map(({ i }) => ({ content: pdfSafe(fmt(r.cells[i].avg)), styles: r.cells[i].split ? { fillColor: SPLIT } : {} })),
          ...(anyLean ? [`${r.leans.yes.length} / ${r.leans.maybe.length} / ${r.leans.no.length}`] : []),
          ...(anyDecision ? [r.candidate.decision ? DECISION_LABEL[r.candidate.decision] : ''] : [])
        ];
      })
    });
    y = (doc as any).lastAutoTable.finalY;
    // What was left out is said here, under the summary it explains, not alone at the end of the report.
    if (left) { y += 6; para(left, M, CW, { size: 8.5, color: MUTED }); }
    y += 20;

    // ---- Kid by kid ------------------------------------------------------------------------
    // A card per kid, built to use the width of the page: the marks run across (a row per coach,
    // a column per station) and the notes sit under them in a panel per coach, side by side.
    let headed = false;
    const pad = 12;
    const innerW = CW - 2 * pad;
    const colGap = 10;
    const panelPad = 9;
    const NOTE = 9.5;
    const LH = 12.4;
    const HEAD_H = 23;
    const SIDE_BY_SIDE_MAX = 3;
    type Item =
      | { kind: 'head'; coach: string }
      | { kind: 'line'; coach: string; lead?: string; s: string }
      | { kind: 'gap'; coach: string; h: number }; // coach '' is the space between two panels
    const itemH = (it: Item) => (it.kind === 'head' ? HEAD_H : it.kind === 'gap' ? it.h : LH);

    for (const r of shown) {
      const c = r.candidate;
      const { scorers, stations: scoredStations, coachAvg } = kidMarks(r, ran);
      const wearing = wearingOn(c, t, opts.sessionId);
      const meta = [c.positions, c.team, c.note].filter(Boolean).join(' - ');
      const lean = [r.leans.yes.length ? `Yes: ${r.leans.yes.join(', ')}` : '', r.leans.maybe.length ? `Maybe: ${r.leans.maybe.join(', ')}` : '', r.leans.no.length ? `No: ${r.leans.no.join(', ')}` : ''].filter(Boolean).join('   ');
      const decision = c.decision ? `Decision: ${DECISION_LABEL[c.decision]}${c.decisionNote ? `. ${c.decisionNote}` : ''}` : '';
      const writers = [...new Set(r.notes.map((n) => n.by))].sort((a, b) => a.localeCompare(b));

      /** One coach's notes as lines that fit a panel `w` wide: his name, then each note with its station in bold. */
      const coachItems = (by: string, w: number): Item[] => {
        const tw = w - 2 * panelPad;
        const items: Item[] = [{ kind: 'head', coach: by }];
        for (const n of r.notes.filter((x) => x.by === by)) {
          const lead = n.stationId === NOTE_STATION ? '' : `${reportStationName(t, n.stationId)}: `;
          const night = !opts.sessionId && noteNights > 1 && reportSessionName(t, n.sessionId) ? ` (${reportSessionName(t, n.sessionId)})` : '';
          const body = pdfSafe(`${n.text}${night}`);
          const leadW = lead ? widthOf(pdfSafe(lead), { size: NOTE, bold: true }) : 0;
          if (lead && tw - leadW < 60) {
            // A station name too long to share its line: it gets its own, and the note starts under it.
            items.push({ kind: 'line', coach: by, lead, s: '' });
            wrap(body, tw, { size: NOTE }).forEach((s) => items.push({ kind: 'line', coach: by, s }));
          } else {
            const firstFit = wrap(body, tw - leadW, { size: NOTE });
            const first = firstFit[0] ?? '';
            items.push({ kind: 'line', coach: by, lead: lead || undefined, s: first });
            if (firstFit.length > 1) wrap(body.slice(first.length).trim(), tw, { size: NOTE }).forEach((s) => items.push({ kind: 'line', coach: by, s }));
          }
          items.push({ kind: 'gap', coach: by, h: 4 });
        }
        items.push({ kind: 'gap', coach: by, h: 5 });
        return items;
      };
      /**
       * Panels into columns. Tries one column, two, three (as many as stay readable) and keeps the
       * shortest arrangement, so three coaches who each wrote a little sit side by side and one coach
       * who wrote a lot does not leave two empty columns beside him.
       */
      // With three stations or fewer the marks table is narrow, so the notes sit beside it and the
      // card stays short; with more, the table takes the full width and the notes go under it.
      const side = scorers.length > 0 && scoredStations.length <= SIDE_BY_SIDE_MAX;
      const tableW = side ? 66 + (scoredStations.length + 1) * 58 : innerW;
      const notesX = side ? M + pad + tableW + 18 : M + pad;
      const notesW = side ? innerW - tableW - 18 : innerW;
      const layoutNotes = () => {
        const maxK = Math.max(1, Math.min(writers.length, Math.floor((notesW + colGap) / (150 + colGap))));
        let best: { w: number; cols: Item[][]; h: number } | undefined;
        for (let k = 1; k <= maxK; k++) {
          const w = (notesW - (k - 1) * colGap) / k;
          const blocks = writers.map((by) => { const items = coachItems(by, w); return { by, items, h: items.reduce((s, it) => s + itemH(it), 0) + 6 }; });
          const cols = Array.from({ length: k }, () => ({ h: 0, blocks: [] as typeof blocks }));
          for (const b of [...blocks].sort((x, z) => z.h - x.h)) { const shortest = cols.reduce((m, x) => (x.h < m.h ? x : m), cols[0]); shortest.blocks.push(b); shortest.h += b.h; }
          cols.forEach((col) => col.blocks.sort((x, z) => x.by.localeCompare(z.by)));
          cols.sort((x, z) => (x.blocks[0]?.by ?? '~').localeCompare(z.blocks[0]?.by ?? '~'));
          const h = Math.max(...cols.map((col) => col.h));
          // More columns only when they save real room; otherwise the wider, easier read wins.
          if (!best || h < best.h - 10) best = { w, h, cols: cols.map((col) => col.blocks.flatMap((b) => [...b.items, { kind: 'gap', coach: '', h: 6 } as Item])) };
        }
        return best!;
      };
      const layout = writers.length ? layoutNotes() : undefined;

      const headBar = meta ? 42 : 32;
      const wearLines = wearing ? wrap(`Wearing: ${wearing}`, CW - 2 * pad, { size: 9 }) : [];
      const wearH = wearLines.length ? wearLines.length * 12 + 8 : 0;
      const tableH = scorers.length ? 32 + (scorers.length + 1) * 19 : 16;
      const leanLines = lean ? wrap(`Take him?  ${lean}`, tableW, { size: 9.5, bold: true }) : [];
      const decisionLines = decision ? wrap(decision, tableW, { size: 9.5, bold: true }) : [];
      const extras = (leanLines.length ? leanLines.length * 13 + 4 : 0) + (decisionLines.length ? decisionLines.length * 13 + 4 : 0);
      const notesH = 18 + (layout ? layout.h : 14);
      const topH = headBar + 4 + wearH + 8;
      // What has to be on the page with the name bar, and the whole card's height.
      const fixedH = side ? topH : topH + tableH + extras + 8;
      const restH = side ? Math.max(tableH + extras + 8, notesH) : notesH;
      // A card that fits stays whole. One that does not fit starts here when its marks and a fair
      // start on the notes do, and runs on to the next page; otherwise it starts a fresh page.
      // The section heading travels with the first card, never alone at the foot of a page.
      const room = bottom - y - (headed ? 0 : 28);
      if (fixedH + restH + 10 > room && fixedH + (side ? tableH + extras + 8 : Math.min(notesH, 96)) > room) newPage();
      if (!headed) { heading('Kid by kid'); headed = true; }
      let segTop = y; // top of the card's outline on the page being drawn
      const outline = (from: number, to: number) => { doc.setDrawColor(...LINE); doc.setLineWidth(0.8); doc.rect(M, from, CW, to - from, 'S'); };

      // Name bar
      fill(P, M, y, CW, headBar);
      fill(A, M, y + headBar, CW, 4);
      text(kidName(r), M + pad, y + (meta ? 18 : 21), { size: 13.5, bold: true, color: WHITE });
      if (meta) text(wrap(meta, CW - 2 * pad - 90, { size: 9 })[0] ?? '', M + pad, y + 33, { size: 9, color: [214, 224, 238] });
      {
        const bw = 64;
        const bh = headBar - 12;
        fill(A, M + CW - pad - bw, y + 6, bw, bh, 5);
        const lab = 'OVERALL';
        text(lab, M + CW - pad - bw / 2 - widthOf(lab, { size: 6.5, bold: true, space: 1 }) / 2, y + 15, { size: 6.5, bold: true, color: ON_A, space: 1 });
        const val = pdfSafe(fmt(r.overall));
        const vs = meta ? 14 : 11;
        text(val, M + CW - pad - bw / 2 - widthOf(val, { size: vs, bold: true }) / 2, y + (meta ? 31 : 27), { size: vs, bold: true, color: ON_A });
      }
      y += headBar + 4;
      if (wearLines.length) {
        fill(SOFT, M, y, CW, wearH);
        wearLines.forEach((line, i) => text(line, M + pad, y + 13 + i * 12, { size: 9, color: [43, 56, 82] }));
        y += wearH;
      }
      y += 8;

      // The marks, across the page: a row per coach, a column per station, the average underneath.
      const marksTop = y;
      if (scorers.length) {
        const tone = (i: number) => (r.cells[i].split ? { fillColor: SPLIT } : {});
        autoTable(doc, {
          theme: 'plain',
          startY: y,
          margin: { left: M + pad, right: M + pad, top: TOP, bottom: 54 },
          tableWidth: tableW,
          pageBreak: 'avoid',
          rowPageBreak: 'avoid',
          styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 4.5, bottom: 4.5, left: 4, right: 4 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.6 } as any, halign: 'center', valign: 'middle' },
          headStyles: { fontStyle: 'bold', fontSize: 7.5, textColor: P, lineColor: A, lineWidth: { bottom: 1.6 } as any, valign: 'bottom' },
          columnStyles: { 0: { halign: 'left', cellWidth: 66 } },
          willDrawPage: () => { if (doc.getCurrentPageInfo().pageNumber > 1) colorBar(); },
          head: [[{ content: 'COACH', styles: { halign: 'left' as const } }, ...scoredStations.map(({ st }) => pdfSafe(st.label)), 'OVERALL']],
          body: [
            ...scorers.map((by) => [
              { content: pdfSafe(by), styles: { fontStyle: 'bold' as const } },
              ...scoredStations.map(({ i }) => { const v = r.cells[i].byCoach.find((x) => x.by === by); return { content: v ? fmt(v.value) : '-', styles: tone(i) }; }),
              { content: pdfSafe(fmt(coachAvg[by])), styles: { textColor: MUTED } }
            ]),
            [
              { content: 'Average', styles: { fontStyle: 'bold' as const, textColor: P, lineWidth: 0 as any } },
              ...scoredStations.map(({ i }) => ({ content: pdfSafe(fmt(r.cells[i].avg)), styles: { ...tone(i), fontStyle: 'bold' as const, textColor: P, lineWidth: 0 as any } })),
              { content: pdfSafe(fmt(r.overall)), styles: { fontStyle: 'bold' as const, textColor: P, lineWidth: 0 as any } }
            ]
          ]
        });
        y = (doc as any).lastAutoTable.finalY + 8;
      } else {
        text('No station marks.', M + pad, y + 10, { size: 9, color: MUTED });
        y += 20;
      }
      for (const line of leanLines) { text(line, M + pad, y + 10, { size: 9.5, bold: true }); y += 13; }
      if (leanLines.length) y += 4;
      for (const line of decisionLines) { text(line, M + pad, y + 10, { size: 9.5, bold: true, color: P }); y += 13; }
      if (decisionLines.length) y += 4;
      // Beside the marks: the notes start level with the top of the table, and the card ends at
      // whichever of the two runs lower (unless the notes ran on to another page).
      const marksBottom = y;
      const marksPage = doc.getNumberOfPages();
      if (side) y = marksTop;

      // What the coaches wrote: a panel per coach, in columns, running on to the next page if it must.
      if (y + 16 + HEAD_H + LH * 2 > bottom) { outline(segTop, bottom + 4); newPage(); segTop = y - 6; y += 4; }
      text('WHAT THE COACHES WROTE', notesX, y + 9, { size: 8, bold: true, color: P, space: 0.6 });
      y += 16;
      if (!layout) {
        text('No written notes.', notesX, y + 9, { size: 9, color: MUTED });
        y += 14;
      } else {
        const w = layout.w;
        const at = layout.cols.map(() => 0);
        const cut: Array<string | undefined> = layout.cols.map(() => undefined); // a coach whose panel was cut by the page
        const drawHead = (label: string, x: number, yy: number) => { text(label, x + panelPad, yy + 14, { size: 10, bold: true, color: P }); fill(A, x + panelPad, yy + 18.5, w - 2 * panelPad, 1.2); };
        for (let guard = 0; guard < 200; guard++) {
          const top = y;
          let low = top;
          const panels: Array<{ x: number; from: number; to: number }> = [];
          const ops: Array<() => void> = [];
          layout.cols.forEach((q, ci) => {
            const x = notesX + ci * (w + colGap);
            let cy = top;
            let from: number | undefined;
            let who = '';
            const close = () => { if (from !== undefined && cy > from) panels.push({ x, from, to: cy }); from = undefined; };
            if (cut[ci]) { const label = `${cut[ci]}, continued`; who = cut[ci]!; from = cy; const yy = cy; ops.push(() => drawHead(label, x, yy)); cy += HEAD_H; cut[ci] = undefined; }
            while (at[ci] < q.length) {
              const it = q[at[ci]];
              // A name is never left alone at the foot of a page: it needs its first line with it.
              if (cy + itemH(it) + (it.kind === 'head' ? LH : 0) > bottom) break;
              const yy = cy;
              if (it.kind === 'head') { close(); from = cy; who = it.coach; ops.push(() => drawHead(it.coach, x, yy)); }
              else if (it.kind === 'line') {
                ops.push(() => {
                  const lw = it.lead ? text(it.lead, x + panelPad, yy + NOTE, { size: NOTE, bold: true, color: A_TEXT }) : 0;
                  if (it.s) text(it.s, x + panelPad + lw, yy + NOTE, { size: NOTE });
                });
              } else if (!it.coach) close();
              cy += itemH(it);
              at[ci]++;
            }
            // Stopped in the middle of a coach's notes: his name leads the next page. (The stop can
            // land on the small space between two of his notes, so look past it for the next line.)
            if (from !== undefined) {
              let k = at[ci];
              while (k < q.length && q[k].kind === 'gap' && q[k].coach === who) k++;
              if (k < q.length && q[k].kind === 'line') { cut[ci] = who; at[ci] = k; }
            }
            close();
            low = Math.max(low, cy);
          });
          for (const p of panels) fill(SOFTER, p.x, p.from, w, p.to - p.from, 5);
          for (const op of ops) op();
          y = low;
          if (!layout.cols.some((q, ci) => at[ci] < q.length)) break;
          outline(segTop, bottom + 4);
          newPage();
          segTop = y - 6;
          y += 4;
        }
      }
      if (side && doc.getNumberOfPages() === marksPage) y = Math.max(y, marksBottom);
      const cardBottom = y + 6;
      outline(segTop, cardBottom);
      y = cardBottom + 14;
    }
  }

  if (left && !shown.length) { need(30); para(left, M, CW, { size: 9, color: MUTED, gap: 4 }); }

  // Every page: who it is for, whose it is, and where it sits in the stack.
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    fill(P, M, H - 36, CW, 1.6);
    if (brand) text(brand.footer || brand.name, M, H - 22, { size: 8.5, bold: true, color: P });
    const mid = 'For coaches only. Do not share with families or players.';
    text(mid, W / 2 - widthOf(mid, { size: 8 }) / 2, H - 22, { size: 8, color: MUTED });
    text(`Page ${i} of ${pages}`, W - M, H - 22, { size: 8, color: MUTED, right: true });
  }
  return new Uint8Array(doc.output('arraybuffer'));
}
