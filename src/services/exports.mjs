import writeExcelFile from 'write-excel-file/node';
import PDFDocument from 'pdfkit';
import { fail } from '../errors.mjs';

export async function exportReport(report, format) {
  const filename = report.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (format === 'csv') {
    const cell = (value) =>
      '"' +
      String(value ?? '')
        .replace(/^[\s]*[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    return {
      filename: filename + '.csv',
      type: 'text/csv; charset=utf-8',
      buffer: Buffer.from(
        [report.columns, ...report.rows].map((row) => row.map(cell).join(',')).join('\r\n'),
      ),
    };
  }
  if (format === 'xlsx') {
    const header = report.columns.map((value) => ({
      value,
      fontWeight: 'bold',
      textColor: '#FFFFFF',
      backgroundColor: '#125FA7',
    }));
    const data = report.rows.map((row) => row.map((value) => ({ value: value ?? '' })));
    const buffer = await writeExcelFile([header, ...data], {
      stickyRowsCount: 1,
      autoFilter: {
        from: { row: 1, column: 1 },
        to: { row: data.length + 1, column: header.length },
      },
      columns: report.columns.map(() => ({ width: 24 })),
    }).toBuffer();
    return {
      filename: filename + '.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    };
  }
  if (report.rows.length > 2000)
    fail(400, 'Use a smaller date range or choose Excel for more than 2,000 records');
  if (format !== 'pdf') fail(400, 'Choose xlsx or pdf');
  const document = new PDFDocument({
    size: 'A3',
    layout: 'landscape',
    margin: 32,
    autoFirstPage: true,
  });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
  });
  const width = (document.page.width - 64) / report.columns.length;
  const row = (values, heading = false) => {
    const valuesForPrint = values.map((v) => String(v ?? '').replace(/\s+/g, ' '));
    document.font(heading ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const height = Math.max(
      22,
      ...valuesForPrint.map(
        (value) => document.heightOfString(String(value ?? ''), { width: width - 10 }) + 12,
      ),
    );
    if (document.y + height > document.page.height - 38) {
      document.addPage();
      row(report.columns, true);
    }
    const y = document.y;
    valuesForPrint.forEach((value, index) => {
      if (heading) document.rect(32 + index * width, y, width, height).fill('#e8f1fb');
      document.fillColor('#172b40').text(String(value ?? ''), 37 + index * width, y + 5, {
        width: width - 10,
        height: Math.min(height, 700) - 8,
        ellipsis: true,
      });
    });
    document
      .moveTo(32, y + height)
      .lineTo(document.page.width - 32, y + height)
      .strokeColor('#d8e2ec')
      .stroke();
    document.x = 32;
    document.y = y + height;
  };
  document.fontSize(20).text(report.title);
  document
    .fontSize(9)
    .text(
      `${report.rows.length} records · Generated ${new Date(report.generatedAt).toISOString()} · UTC`,
    );
  document.moveDown();
  row(report.columns, true);
  report.rows.forEach((values) => row(values));
  document.end();
  return { filename: filename + '.pdf', type: 'application/pdf', buffer: await finished };
}
