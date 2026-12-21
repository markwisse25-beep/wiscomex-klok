import PDFDocument from 'pdfkit';
import {
  DEFAULT_TIMEZONE,
  MonthSummary,
  WeekSummary,
  formatMinutes,
  nowInTz,
} from './time-calc.js';
import type { EmployeeRecord } from './db.js';

export interface EmployeeMonthReport {
  employee: EmployeeRecord;
  summary: MonthSummary;
}

export interface EmployeeWeekReport {
  employee: EmployeeRecord;
  summary: WeekSummary;
}

function bufferFromPdf(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 45 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

function drawTableRow(
  doc: PDFKit.PDFDocument,
  y: number,
  cols: Array<{ text: string; x: number; width: number; align?: 'left' | 'right' | 'center' }>,
  opts: { bold?: boolean; color?: string; fontSize?: number } = {}
): void {
  doc
    .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(opts.fontSize ?? 9)
    .fillColor(opts.color ?? '#1f2937');

  for (const col of cols) {
    doc.text(col.text, col.x, y, {
      width: col.width,
      align: col.align ?? 'left',
      lineBreak: false,
    });
  }
}

export function buildMonthReportPdf(
  reports: EmployeeMonthReport[],
  monthLabel: string,
  tz = DEFAULT_TIMEZONE
): Promise<Buffer> {
  const generatedAt = nowInTz(tz).toFormat('dd-MM-yyyy HH:mm');

  return bufferFromPdf((doc) => {
    // Cover / Summary page
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0f172a').text(`Wiscomex — Urenoverzicht ${monthLabel}`);
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(`Gegenereerd op ${generatedAt} (${tz}) • Automatische pauze: 60 min bij dienst > 5u30`);
    doc.moveDown(1.2);

    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('Samenvatting per medewerker');
    doc.moveDown(0.5);

    let y = doc.y;
    const summaryCols = (
      name: string,
      days: string,
      gross: string,
      brk: string,
      net: string,
      warn: string
    ) => [
      { text: name, x: 45, width: 150 },
      { text: days, x: 200, width: 55, align: 'right' as const },
      { text: gross, x: 260, width: 65, align: 'right' as const },
      { text: brk, x: 330, width: 55, align: 'right' as const },
      { text: net, x: 390, width: 70, align: 'right' as const },
      { text: warn, x: 468, width: 82, align: 'left' as const },
    ];

    drawTableRow(doc, y, summaryCols('Medewerker', 'Dagen', 'Bruto', 'Pauze', 'Netto', 'Let op'), {
      bold: true,
      color: '#334155',
    });
    y += 16;
    doc.moveTo(45, y).lineTo(550, y).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    y += 8;

    for (const r of reports) {
      const warnText = r.summary.incompleteCount > 0 ? `${r.summary.incompleteCount}x onvolledig` : 'OK';
      drawTableRow(
        doc,
        y,
        summaryCols(
          r.employee.name,
          String(r.summary.workedDays),
          formatMinutes(r.summary.totalGrossMinutes),
          formatMinutes(r.summary.totalBreakMinutes),
          formatMinutes(r.summary.totalNetMinutes),
          warnText
        ),
        { color: r.summary.incompleteCount > 0 ? '#b91c1c' : '#111827' }
      );
      y += 18;
    }

    // Detail page per employee
    for (const r of reports) {
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(`${r.employee.name} — ${monthLabel}`);
      doc.moveDown(0.2);
      doc
        .font('Helvetica')
        .fontSize(9.5)
        .fillColor('#475569')
        .text(
          `Gewerkte dagen: ${r.summary.workedDays}  |  Bruto: ${formatMinutes(r.summary.totalGrossMinutes)}  |  Pauze: ${formatMinutes(r.summary.totalBreakMinutes)}  |  Netto totaal: ${formatMinutes(r.summary.totalNetMinutes)}`
        );

      if (r.summary.incompleteCount > 0) {
        doc.moveDown(0.3);
        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#b91c1c')
          .text(`Let op: ${r.summary.incompleteCount} dag(en) zonder uitkloktijd (niet meegeteld in totaal).`);
      }

      doc.moveDown(0.8);

      const detailCols = (
        date: string,
        day: string,
        cin: string,
        cout: string,
        gross: string,
        brk: string,
        net: string,
        note: string
      ) => [
        { text: date, x: 45, width: 48 },
        { text: day, x: 96, width: 26 },
        { text: cin, x: 126, width: 45, align: 'right' as const },
        { text: cout, x: 176, width: 45, align: 'right' as const },
        { text: gross, x: 228, width: 52, align: 'right' as const },
        { text: brk, x: 286, width: 50, align: 'right' as const },
        { text: net, x: 342, width: 54, align: 'right' as const },
        { text: note, x: 406, width: 144 },
      ];

      let dy = doc.y;
      drawTableRow(doc, dy, detailCols('Datum', 'Dag', 'In', 'Uit', 'Bruto', 'Pauze', 'Netto', 'Opmerking'), {
        bold: true,
        color: '#334155',
      });
      dy += 15;
      doc.moveTo(45, dy).lineTo(550, dy).strokeColor('#cbd5e1').lineWidth(0.7).stroke();
      dy += 6;

      for (const row of r.summary.rows) {
        if (dy > 760) {
          doc.addPage();
          dy = 50;
        }
        if (row.status === 'EMPTY') {
          drawTableRow(
            doc,
            dy,
            detailCols(row.dateLabel, row.dayLabel, '—', '—', '—', '—', '—', ''),
            { color: '#94a3b8' }
          );
        } else if (row.status === 'INCOMPLETE') {
          drawTableRow(
            doc,
            dy,
            detailCols(
              row.dateLabel,
              row.dayLabel,
              row.clockInLabel ?? '—',
              'ONVOLLEDIG',
              '—',
              '—',
              '—',
              'Uitkloktijd ontbreekt'
            ),
            { color: '#b91c1c', bold: true }
          );
        } else {
          drawTableRow(
            doc,
            dy,
            detailCols(
              row.dateLabel,
              row.dayLabel,
              row.clockInLabel ?? '—',
              row.clockOutLabel ?? 'open',
              formatMinutes(row.grossMinutes),
              formatMinutes(row.breakMinutes),
              formatMinutes(row.netMinutes),
              row.note ? `* ${row.note}` : ''
            )
          );
        }
        dy += 15;
      }

      // Weekly overtime overview for completed ISO weeks in this month
      if (r.summary.completedWeeks.length > 0) {
        dy += 12;
        if (dy > 700) {
          doc.addPage();
          dy = 50;
        }
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text('Afgesloten weken (overuren-indicatie)', 45, dy);
        dy += 16;
        for (const wk of r.summary.completedWeeks) {
          const saldo = `${wk.saldoMinutes >= 0 ? '+' : ''}${formatMinutes(wk.saldoMinutes)}`;
          doc
            .font('Helvetica')
            .fontSize(9)
            .fillColor('#334155')
            .text(
              `${wk.weekKey}: ${formatMinutes(wk.totalNetMinutes)} netto  (norm ${formatMinutes(wk.contractMinutes)}, saldo ${saldo})`,
              45,
              dy
            );
          dy += 14;
        }
      }
    }
  });
}

export function buildWeekReportPdf(
  reports: EmployeeWeekReport[],
  weekKey: string,
  tz = DEFAULT_TIMEZONE
): Promise<Buffer> {
  const generatedAt = nowInTz(tz).toFormat('dd-MM-yyyy HH:mm');

  return bufferFromPdf((doc) => {
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#0f172a').text(`Wiscomex — Weekoverzicht ${weekKey}`);
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(`Gegenereerd op ${generatedAt} (${tz})`);
    doc.moveDown(1);

    for (const r of reports) {
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(
        `${r.employee.name} — Netto: ${formatMinutes(r.summary.totalNetMinutes)} (norm ${formatMinutes(r.summary.contractMinutes)}, saldo ${r.summary.saldoMinutes >= 0 ? '+' : ''}${formatMinutes(r.summary.saldoMinutes)})`
      );
      doc.moveDown(0.4);
      let y = doc.y;
      for (const row of r.summary.rows) {
        const line =
          row.status === 'EMPTY'
            ? `${row.dateLabel} (${row.dayLabel}): —`
            : row.status === 'INCOMPLETE'
              ? `${row.dateLabel} (${row.dayLabel}): ${row.clockInLabel} – ONVOLLEDIG`
              : `${row.dateLabel} (${row.dayLabel}): ${row.clockInLabel} – ${row.clockOutLabel ?? 'open'}  |  bruto ${formatMinutes(row.grossMinutes)}  |  pauze ${formatMinutes(row.breakMinutes)}  |  netto ${formatMinutes(row.netMinutes)}`;
        doc
          .font('Helvetica')
          .fontSize(9.5)
          .fillColor(row.status === 'EMPTY' ? '#94a3b8' : row.status === 'INCOMPLETE' ? '#b91c1c' : '#111827')
          .text(line, 45, y);
        y += 14;
      }
      doc.y = y + 10;
    }
  });
}

export function buildShortEmailBody(
  periodLabel: string,
  items: Array<{ name: string; workedDays: number; netMinutes: number; incompleteCount: number }>
): string {
  const lines = [
    `Hoi Rinus,`,
    ``,
    `Hierbij het urenoverzicht van Wiscomex over ${periodLabel} (details staan in de bijgevoegde PDF):`,
    ``,
  ];

  for (const item of items) {
    const warn = item.incompleteCount > 0 ? ` (let op: ${item.incompleteCount}x niet uitgeklokt)` : '';
    lines.push(`- ${item.name}: ${formatMinutes(item.netMinutes)} uur netto (${item.workedDays} dagen)${warn}`);
  }

  lines.push('', 'Groet,', 'Wiscomex Klok');
  return lines.join('\n');
}
