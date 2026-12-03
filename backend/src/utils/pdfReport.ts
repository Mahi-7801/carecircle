export type ReportSectionScope = 'full' | 'attention';

export interface DailyReportPayload {
  date: string;
  endDate?: string;
  section?: ReportSectionScope;
  familyName?: string;
  medicines: Array<{
    id: number;
    medicine_id: number;
    name: string;
    dosage?: string | null;
    scheduled_at: string;
    status: string;
    confirmed_by_name?: string | null;
  }>;
  alerts: Array<{
    id: number;
    status: string;
    scheduled_at: string;
    medicine_name?: string;
    senior_name?: string;
    accepted_by_name?: string | null;
    escalation_level?: number;
  }>;
  checkins: Array<{
    id: number;
    period: string;
    expected_at: string;
    status: string;
    response?: string | null;
    member_name?: string | null;
  }>;
  tasks: Array<{
    id: number;
    title: string;
    status: string;
    priority: string;
    due_at?: string | null;
    assigned_to_name?: string | null;
  }>;
  appointments: Array<{
    id: number;
    doctor_name?: string | null;
    appointment_at: string;
    reason?: string | null;
    status: string;
  }>;
  expenses: Array<{
    id: number;
    category: string;
    amount: string | number;
    spent_on?: string;
    description?: string | null;
  }>;
  shifts: Array<{
    id: number;
    starts_at: string;
    ends_at: string;
    status: string;
    member_name?: string | null;
  }>;
  health: Array<{
    id: number;
    kind: string;
    value_num1: number | null;
    value_num2?: number | null;
    unit?: string | null;
    measured_at: string;
    member_name?: string | null;
  }>;
  missing: Array<{ kind: string; label: string; detail: string; date?: string }>;
}

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM_LIMIT = 56;

function cleanAscii(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[·•]/g, ' - ')
    .replace(/[—–]/g, '-')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\r?\n+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfStr(raw: unknown): string {
  const s = cleanAscii(raw).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  return `(${s})`;
}

function wrapText(raw: unknown, maxWidthPt: number, fontSize: number, bold = false): string[] {
  const text = cleanAscii(raw);
  if (!text) return [''];
  const factor = bold ? 0.56 : 0.52;
  const maxChars = Math.max(12, Math.floor(maxWidthPt / (fontSize * factor)));
  if (text.length <= maxChars) return [text];

  const words = text.split(' ');
  const lines: string[] = [];
  let curr = '';
  for (const word of words) {
    if (!curr) {
      curr = word.length > maxChars ? word.slice(0, maxChars) : word;
      let rest = word.length > maxChars ? word.slice(maxChars) : '';
      while (rest.length > 0) {
        lines.push(curr);
        curr = rest.slice(0, maxChars);
        rest = rest.slice(maxChars);
      }
    } else if (curr.length + 1 + word.length <= maxChars) {
      curr = `${curr} ${word}`;
    } else {
      lines.push(curr);
      curr = word.length > maxChars ? word.slice(0, maxChars) : word;
      let rest = word.length > maxChars ? word.slice(maxChars) : '';
      while (rest.length > 0) {
        lines.push(curr);
        curr = rest.slice(0, maxChars);
        rest = rest.slice(maxChars);
      }
    }
  }
  if (curr) lines.push(curr);
  return lines;
}

function fmtTimeOrDateTime(v: unknown, showDate: boolean): string {
  const s = String(v ?? '');
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
    return showDate ? `${s.slice(5, 10)} ${s.slice(11, 16)}` : s.slice(11, 16);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(5, 10);
  return cleanAscii(s).slice(0, 16) || '-';
}

class PdfWriter {
  private pages: string[][] = [[]];
  private y = PAGE_H - MARGIN;

  private cmds(): string[] {
    return this.pages[this.pages.length - 1];
  }

  currentY(): number {
    return this.y;
  }

  newPage(): void {
    this.pages.push([]);
    this.y = PAGE_H - MARGIN;
  }

  ensureSpace(heightPt: number): void {
    if (this.y - heightPt < BOTTOM_LIMIT) {
      this.newPage();
    }
  }

  moveDown(pts: number): void {
    this.y -= pts;
  }

  rect(
    x: number,
    yBottom: number,
    w: number,
    h: number,
    fillRgb?: [number, number, number],
    strokeRgb?: [number, number, number],
    lineWidth = 0.75
  ): void {
    const out: string[] = ['q'];
    if (fillRgb) out.push(`${fillRgb[0]} ${fillRgb[1]} ${fillRgb[2]} rg`);
    if (strokeRgb) {
      out.push(`${lineWidth} w`);
      out.push(`${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG`);
    }
    out.push(`${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (fillRgb && strokeRgb) out.push('B');
    else if (fillRgb) out.push('f');
    else if (strokeRgb) out.push('S');
    out.push('Q');
    this.cmds().push(out.join(' '));
  }

  line(x1: number, y1: number, x2: number, y2: number, rgb: [number, number, number] = [0.89, 0.88, 0.94], width = 0.6): void {
    this.cmds().push(`q ${width} w ${rgb[0]} ${rgb[1]} ${rgb[2]} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`);
  }

  text(x: number, yBaseline: number, text: unknown, size: number, bold = false, rgb: [number, number, number] = [0.07, 0.09, 0.15]): void {
    const fontKey = bold ? '/F2' : '/F1';
    this.cmds().push(`BT ${fontKey} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x.toFixed(2)} ${yBaseline.toFixed(2)} Tm ${pdfStr(text)} Tj ET`);
  }

  sectionHeading(title: string, subtitle?: string): void {
    this.ensureSpace(28);
    this.moveDown(6);
    this.rect(MARGIN, this.y - 18, CONTENT_W, 20, [0.95, 0.94, 0.99]);
    this.rect(MARGIN, this.y - 18, 3.5, 20, [0.427, 0.157, 0.851]);
    this.text(MARGIN + 10, this.y - 12, title.toUpperCase(), 9.5, true, [0.30, 0.11, 0.58]);
    if (subtitle) {
      this.text(MARGIN + CONTENT_W - Math.min(200, cleanAscii(subtitle).length * 4.8 + 8), this.y - 12, subtitle, 8.5, false, [0.42, 0.45, 0.50]);
    }
    this.moveDown(24);
  }

  buildBuffer(footerLeft: string): Buffer {
    const totalPages = this.pages.length;
    for (let i = 0; i < totalPages; i += 1) {
      const pageNum = i + 1;
      const cmds = this.pages[i];
      cmds.push(`q 0.6 w 0.89 0.88 0.94 RG ${MARGIN} 36 m ${PAGE_W - MARGIN} 36 l S Q`);
      cmds.push(`BT /F1 8 Tf 0.42 0.45 0.50 rg 1 0 0 1 ${MARGIN} 24 Tm ${pdfStr(footerLeft)} Tj ET`);
      const pageTag = `Page ${pageNum} of ${totalPages}`;
      cmds.push(`BT /F1 8 Tf 0.42 0.45 0.50 rg 1 0 0 1 ${(PAGE_W - MARGIN - pageTag.length * 4.2).toFixed(2)} 24 Tm ${pdfStr(pageTag)} Tj ET`);
    }

    const objects: string[] = [];
    objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    const pageObjIds: number[] = [];
    const baseObjId = 5;
    for (let i = 0; i < totalPages; i += 1) {
      pageObjIds.push(baseObjId + i * 2 + 1);
    }
    objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`);
    objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');
    objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n');

    for (let i = 0; i < totalPages; i += 1) {
      const contentObjId = baseObjId + i * 2;
      const pageObjId = contentObjId + 1;
      const streamBody = `${this.pages[i].join('\n')}\n`;
      const streamLen = Buffer.byteLength(streamBody, 'latin1');
      objects.push(`${contentObjId} 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamBody}endstream\nendobj\n`);
      objects.push(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
      );
    }

    const parts: string[] = ['%PDF-1.4\n'];
    const offsets: number[] = [0];
    let byteCursor = Buffer.byteLength(parts[0], 'latin1');
    for (const obj of objects) {
      offsets.push(byteCursor);
      parts.push(obj);
      byteCursor += Buffer.byteLength(obj, 'latin1');
    }

    const xrefOffset = byteCursor;
    const xrefRows = [`xref\n0 ${offsets.length}\n0000000000 65535 f \n`];
    for (let i = 1; i < offsets.length; i += 1) {
      xrefRows.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    xrefRows.push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
    parts.push(xrefRows.join(''));

    return Buffer.from(parts.join(''), 'latin1');
  }
}

/** Render a CareCircle daily or multi-day report PDF (full report or Needs Attention). */
export function buildDailyReportPdf(report: DailyReportPayload): Buffer {
  const doc = new PdfWriter();
  const famName = cleanAscii(report.familyName) || 'CareCircle Family';
  const startDate = report.date;
  const endDate = report.endDate && report.endDate >= startDate ? report.endDate : startDate;
  const isRange = endDate !== startDate;
  const scope: ReportSectionScope = report.section === 'attention' ? 'attention' : 'full';
  const generatedStamp = cleanAscii(new Date().toISOString().replace('T', ' ').slice(0, 16)) + ' UTC';
  const dateLabel = isRange ? `${startDate} to ${endDate}` : startDate;

  // Header Banner
  const bannerH = 68;
  const bannerY = doc.currentY() - bannerH;
  const bannerRgb: [number, number, number] = scope === 'attention' ? [0.72, 0.12, 0.18] : [0.427, 0.157, 0.851];
  const headerTitle = scope === 'attention' ? 'CareCircle Needs Attention Report' : 'CareCircle Daily Care Report';
  doc.rect(MARGIN, bannerY, CONTENT_W, bannerH, bannerRgb);
  doc.text(MARGIN + 16, bannerY + 42, headerTitle, 17, true, [1, 1, 1]);
  doc.text(MARGIN + 16, bannerY + 24, `${famName}  |  Period: ${dateLabel}`, 10, false, [0.95, 0.92, 1]);
  doc.text(MARGIN + 16, bannerY + 10, `Generated: ${generatedStamp}`, 8, false, [0.9, 0.85, 0.98]);
  doc.moveDown(bannerH + 14);

  // KPI Metrics Summary Strip
  const totalMeds = report.medicines.length;
  const takenMeds = report.medicines.filter((m) => m.status === 'CONFIRMED').length;
  const missedMeds = report.medicines.filter((m) => m.status === 'MISSED').length;
  const adherencePct = totalMeds > 0 ? Math.round((takenMeds / totalMeds) * 100) : 100;
  const checkDone = report.checkins.filter((c) => c.status === 'SUBMITTED').length;
  const checkTotal = report.checkins.length;
  const openAlerts = report.alerts.filter((a) => !['MEDICINE_CONFIRMED', 'RESOLVED', 'CANCELLED'].includes(String(a.status))).length;
  const totalExpense = report.expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const missingAlertCount = report.missing.filter((m) => m.kind === 'ALERT').length;
  const missingMedCount = report.missing.filter((m) => m.kind === 'MEDICINE').length;
  const missingCheckinCount = report.missing.filter((m) => m.kind === 'CHECKIN').length;
  const missingOtherCount = report.missing.length - missingAlertCount - missingMedCount - missingCheckinCount;

  const kpis = scope === 'attention'
    ? [
        {
          label: 'TOTAL ATTENTION',
          value: `${report.missing.length}`,
          sub: isRange ? 'Items across range' : 'Open/missed today',
          fill: report.missing.length > 0 ? ([1, 0.94, 0.94] as [number, number, number]) : ([0.92, 0.98, 0.95] as [number, number, number]),
          accent: report.missing.length > 0 ? ([0.86, 0.15, 0.15] as [number, number, number]) : ([0.02, 0.59, 0.41] as [number, number, number]),
        },
        {
          label: 'CARE ALERTS',
          value: `${missingAlertCount}`,
          sub: 'Unresolved alerts',
          fill: [1, 0.95, 0.95] as [number, number, number],
          accent: [0.86, 0.15, 0.15] as [number, number, number],
        },
        {
          label: 'MEDICINES DUE',
          value: `${missingMedCount}`,
          sub: `${missedMeds} missed doses`,
          fill: [1, 0.97, 0.91] as [number, number, number],
          accent: [0.85, 0.47, 0.02] as [number, number, number],
        },
        {
          label: 'CHECK-INS / TASKS',
          value: `${missingCheckinCount + missingOtherCount}`,
          sub: `${missingCheckinCount} check-ins | ${missingOtherCount} tasks/appts`,
          fill: [0.95, 0.94, 0.99] as [number, number, number],
          accent: [0.427, 0.157, 0.851] as [number, number, number],
        },
      ]
    : [
        {
          label: 'MEDICINES ADHERENCE',
          value: totalMeds > 0 ? `${takenMeds}/${totalMeds} (${adherencePct}%)` : '0 scheduled',
          sub: missedMeds > 0 ? `${missedMeds} missed` : totalMeds > 0 ? 'On schedule' : 'No doses',
          fill: [0.95, 0.94, 0.99] as [number, number, number],
          accent: [0.427, 0.157, 0.851] as [number, number, number],
        },
        {
          label: 'DAILY CHECK-INS',
          value: `${checkDone}/${checkTotal}`,
          sub: checkTotal > 0 ? `${checkTotal - checkDone} awaiting` : 'None recorded',
          fill: [0.92, 0.98, 0.95] as [number, number, number],
          accent: [0.02, 0.59, 0.41] as [number, number, number],
        },
        {
          label: 'CARE ALERTS',
          value: `${report.alerts.length}`,
          sub: openAlerts > 0 ? `${openAlerts} need action` : 'All resolved',
          fill: openAlerts > 0 ? ([1, 0.94, 0.94] as [number, number, number]) : ([0.95, 0.97, 1] as [number, number, number]),
          accent: openAlerts > 0 ? ([0.86, 0.15, 0.15] as [number, number, number]) : ([0.15, 0.39, 0.92] as [number, number, number]),
        },
        {
          label: 'NEEDS ATTENTION',
          value: `${report.missing.length}`,
          sub: report.appointments.length > 0 || totalExpense > 0
            ? `${report.appointments.length} appt | Rs. ${totalExpense.toFixed(0)}`
            : `${report.tasks.length} tasks`,
          fill: report.missing.length > 0 ? ([1, 0.97, 0.91] as [number, number, number]) : ([0.92, 0.98, 0.95] as [number, number, number]),
          accent: report.missing.length > 0 ? ([0.85, 0.47, 0.02] as [number, number, number]) : ([0.02, 0.59, 0.41] as [number, number, number]),
        },
      ];

  const cardGap = 8;
  const cardW = (CONTENT_W - cardGap * 3) / 4;
  const cardH = 54;
  const kpiY = doc.currentY() - cardH;
  for (let i = 0; i < kpis.length; i += 1) {
    const k = kpis[i];
    const x = MARGIN + i * (cardW + cardGap);
    doc.rect(x, kpiY, cardW, cardH, k.fill, [0.87, 0.86, 0.92], 0.6);
    doc.rect(x, kpiY + cardH - 3, cardW, 3, k.accent);
    doc.text(x + 8, kpiY + 38, k.label, 7, true, [0.42, 0.45, 0.50]);
    doc.text(x + 8, kpiY + 21, k.value, 12, true, k.accent);
    doc.text(x + 8, kpiY + 8, k.sub, 7.5, false, [0.30, 0.33, 0.38]);
  }
  doc.moveDown(cardH + 14);

  // Needs Attention / Missing Items Section (included prominently in both modes)
  doc.sectionHeading('Missing / Needs Attention', `${report.missing.length} item(s)`);
  if (report.missing.length === 0) {
    doc.ensureSpace(32);
    const boxY = doc.currentY() - 26;
    doc.rect(MARGIN, boxY, CONTENT_W, 26, [0.92, 0.98, 0.95], [0.65, 0.90, 0.78], 0.6);
    doc.text(MARGIN + 10, boxY + 9, 'Everything for this period is complete. No pending or missed care items.', 9.5, true, [0.02, 0.47, 0.34]);
    doc.moveDown(34);
  } else {
    for (const item of report.missing) {
      const detailText = item.date && isRange ? `[${item.date}] ${item.detail}` : item.detail;
      const detailLines = wrapText(detailText, CONTENT_W - 104, 8.5);
      const rowH = 20 + (detailLines.length - 1) * 11 + 8;
      doc.ensureSpace(rowH + 4);
      const yBottom = doc.currentY() - rowH;
      const isAlert = item.kind === 'ALERT';
      const fill: [number, number, number] = isAlert ? [1, 0.95, 0.95] : [1, 0.98, 0.93];
      const accent: [number, number, number] = isAlert ? [0.86, 0.15, 0.15] : [0.85, 0.47, 0.02];
      doc.rect(MARGIN, yBottom, CONTENT_W, rowH, fill, [0.92, 0.87, 0.84], 0.5);
      doc.rect(MARGIN, yBottom, 3, rowH, accent);
      doc.text(MARGIN + 10, yBottom + rowH - 13, `[${cleanAscii(item.kind)}]`, 7.5, true, accent);
      doc.text(MARGIN + 84, yBottom + rowH - 13, cleanAscii(item.label).slice(0, 62), 9, true, [0.07, 0.09, 0.15]);
      for (let li = 0; li < detailLines.length; li += 1) {
        doc.text(MARGIN + 84, yBottom + rowH - 25 - li * 11, detailLines[li], 8.5, false, [0.35, 0.38, 0.44]);
      }
      doc.moveDown(rowH + 4);
    }
    doc.moveDown(6);
  }

  if (scope === 'attention') {
    return doc.buildBuffer(`CareCircle Needs Attention Report | ${famName} | ${dateLabel}`);
  }

  const timeColW = isRange ? 82 : 56;
  const renderRowsSection = (
    title: string,
    subtitle: string,
    columns: Array<{ label: string; width: number }>,
    rows: string[][],
    emptyLabel: string
  ) => {
    doc.sectionHeading(title, subtitle);
    if (rows.length === 0) {
      doc.ensureSpace(22);
      doc.text(MARGIN + 8, doc.currentY() - 12, emptyLabel, 8.5, false, [0.42, 0.45, 0.50]);
      doc.moveDown(22);
      return;
    }

    doc.ensureSpace(24);
    const hdrY = doc.currentY() - 18;
    doc.rect(MARGIN, hdrY, CONTENT_W, 18, [0.94, 0.94, 0.97]);
    let cx = MARGIN + 6;
    for (const col of columns) {
      doc.text(cx, hdrY + 5, col.label.toUpperCase(), 7.5, true, [0.35, 0.38, 0.44]);
      cx += col.width;
    }
    doc.moveDown(20);

    for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
      const cells = rows[rIdx];
      const wrappedCells = cells.map((c, idx) => wrapText(c, columns[idx].width - 8, 8.5, idx === 1));
      const maxLines = Math.max(1, ...wrappedCells.map((w) => w.length));
      const rowH = maxLines * 11 + 8;

      if (doc.currentY() - rowH < BOTTOM_LIMIT) {
        doc.newPage();
        const rHdrY = doc.currentY() - 18;
        doc.rect(MARGIN, rHdrY, CONTENT_W, 18, [0.94, 0.94, 0.97]);
        let rcx = MARGIN + 6;
        for (const col of columns) {
          doc.text(rcx, rHdrY + 5, col.label.toUpperCase(), 7.5, true, [0.35, 0.38, 0.44]);
          rcx += col.width;
        }
        doc.moveDown(20);
      }

      const yBottom = doc.currentY() - rowH;
      if (rIdx % 2 === 1) {
        doc.rect(MARGIN, yBottom, CONTENT_W, rowH, [0.985, 0.985, 0.995]);
      }
      let colX = MARGIN + 6;
      for (let cIdx = 0; cIdx < columns.length; cIdx += 1) {
        const lines = wrappedCells[cIdx] ?? [''];
        const isStatusCol = cIdx === columns.length - 1;
        const val = cleanAscii(cells[cIdx]).toUpperCase();
        const rgb: [number, number, number] = isStatusCol
          ? val.includes('CONFIRMED') || val.includes('TAKEN') || val.includes('COMPLETED') || val.includes('SUBMITTED') || val.includes('RESOLVED')
            ? [0.02, 0.50, 0.34]
            : val.includes('MISSED') || val.includes('CANCELLED') || val.includes('ESCALATED') || val.includes('HELP')
              ? [0.78, 0.14, 0.14]
              : [0.32, 0.35, 0.42]
          : [0.07, 0.09, 0.15];
        for (let lIdx = 0; lIdx < lines.length; lIdx += 1) {
          doc.text(colX, yBottom + rowH - 12 - lIdx * 11, lines[lIdx], 8.5, cIdx === 1 || isStatusCol, rgb);
        }
        colX += columns[cIdx].width;
      }
      doc.line(MARGIN, yBottom, MARGIN + CONTENT_W, yBottom, [0.92, 0.91, 0.95], 0.4);
      doc.moveDown(rowH);
    }
    doc.moveDown(8);
  };

  renderRowsSection(
    'Medicines Schedule',
    `${takenMeds} taken of ${totalMeds}`,
    [
      { label: isRange ? 'Date / Time' : 'Time', width: timeColW },
      { label: 'Medicine & Dosage', width: 224 - (timeColW - 56) },
      { label: 'Confirmed By', width: 130 },
      { label: 'Status', width: CONTENT_W - (224 - (timeColW - 56) + timeColW + 130) },
    ],
    report.medicines.map((m) => [
      fmtTimeOrDateTime(m.scheduled_at, isRange),
      m.dosage ? `${m.name} (${m.dosage})` : m.name,
      m.confirmed_by_name ?? '-',
      m.status,
    ]),
    'No medicines scheduled for this period.'
  );

  renderRowsSection(
    'Family Daily Check-Ins',
    `${checkDone} of ${checkTotal} submitted`,
    [
      { label: isRange ? 'Date / Slot' : 'Period', width: isRange ? 112 : 88 },
      { label: 'Member', width: isRange ? 176 : 200 },
      { label: 'Response', width: 120 },
      { label: 'Status', width: CONTENT_W - 408 },
    ],
    report.checkins.map((c) => [
      isRange
        ? `${String(c.expected_at).slice(5, 10)} ${c.period === 'NIGHT' ? 'EVENING' : c.period}`
        : c.period === 'NIGHT' ? 'EVENING' : c.period,
      c.member_name ?? 'Member',
      c.response ?? '-',
      c.status,
    ]),
    'No check-in slots recorded for this period.'
  );

  if (report.alerts.length > 0) {
    renderRowsSection(
      'Care Alerts',
      `${report.alerts.length} alert(s)`,
      [
        { label: isRange ? 'Date / Time' : 'Time', width: timeColW },
        { label: 'Medicine / Member', width: 220 - (timeColW - 56) },
        { label: 'Handled By', width: 130 },
        { label: 'Status', width: CONTENT_W - (220 - (timeColW - 56) + timeColW + 130) },
      ],
      report.alerts.map((a) => [
        fmtTimeOrDateTime(a.scheduled_at, isRange),
        `${a.medicine_name ?? 'Medicine'}${a.senior_name ? ` - ${a.senior_name}` : ''}`,
        a.accepted_by_name ?? 'Unassigned',
        a.status,
      ]),
      'No alerts.'
    );
  }

  if (report.tasks.length > 0) {
    renderRowsSection(
      'Care Tasks',
      `${report.tasks.length} task(s)`,
      [
        { label: 'Priority', width: 68 },
        { label: 'Task', width: 230 },
        { label: 'Assigned To', width: 120 },
        { label: 'Status', width: CONTENT_W - 418 },
      ],
      report.tasks.map((t) => [t.priority, t.title, t.assigned_to_name ?? 'Unassigned', t.status]),
      'No tasks.'
    );
  }

  if (report.appointments.length > 0) {
    renderRowsSection(
      'Appointments',
      `${report.appointments.length} visit(s)`,
      [
        { label: isRange ? 'Date / Time' : 'Time', width: timeColW },
        { label: 'Doctor', width: 164 - (timeColW - 56) },
        { label: 'Reason', width: 190 },
        { label: 'Status', width: CONTENT_W - (164 - (timeColW - 56) + timeColW + 190) },
      ],
      report.appointments.map((a) => [
        fmtTimeOrDateTime(a.appointment_at, isRange),
        a.doctor_name ?? 'Doctor',
        a.reason ?? '-',
        a.status,
      ]),
      'No appointments.'
    );
  }

  if (report.health.length > 0) {
    renderRowsSection(
      'Health Vitals',
      `${report.health.length} reading(s)`,
      [
        { label: isRange ? 'Date / Time' : 'Time', width: timeColW },
        { label: 'Metric & Value', width: 224 - (timeColW - 56) },
        { label: 'Member', width: 130 },
        { label: 'Unit', width: CONTENT_W - (224 - (timeColW - 56) + timeColW + 130) },
      ],
      report.health.map((h) => [
        fmtTimeOrDateTime(h.measured_at, isRange),
        `${h.kind}: ${h.value_num1 ?? ''}${h.value_num2 != null ? `/${h.value_num2}` : ''}`,
        h.member_name ?? '-',
        h.unit ?? '-',
      ]),
      'No health vitals.'
    );
  }

  if (report.expenses.length > 0 || report.shifts.length > 0) {
    const extraRows: string[][] = [
      ...report.expenses.map((e) => [
        'Expense',
        `${e.category}${e.description ? ` - ${e.description}` : ''}`,
        e.spent_on ? String(e.spent_on).slice(0, 10) : '-',
        `Rs. ${Number(e.amount || 0).toFixed(0)}`,
      ]),
      ...report.shifts.map((s) => [
        'Shift',
        s.member_name ?? 'Caregiver',
        `${fmtTimeOrDateTime(s.starts_at, isRange)} - ${fmtTimeOrDateTime(s.ends_at, false)}`,
        s.status,
      ]),
    ];
    renderRowsSection(
      'Care Shifts & Expenses',
      totalExpense > 0 ? `Expenses Total: Rs. ${totalExpense.toFixed(0)}` : `${report.shifts.length} shift(s)`,
      [
        { label: 'Type', width: 64 },
        { label: 'Details', width: 220 },
        { label: 'Window', width: 130 },
        { label: 'Amount / Status', width: CONTENT_W - 414 },
      ],
      extraRows,
      'None recorded.'
    );
  }

  return doc.buildBuffer(`CareCircle Daily Care Report | ${famName} | ${dateLabel}`);
}
