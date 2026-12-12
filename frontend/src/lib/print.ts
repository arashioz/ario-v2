import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';

const A4_MARGIN_MM = 10;
const RENDER_WIDTH_PX = 794; // A4 width at 96 dpi

/**
 * Render an element to a multi-page A4 PDF and download it.
 *
 * Printing the live page (`window.print()` or an iframe) produced blank sheets inside the
 * Ionic modal, so we rasterise a detached copy of the element at A4 width with html2canvas
 * and paginate it into jsPDF. The result is a real PDF file, not a print dialog.
 */
export async function printElement(el: HTMLElement, fileName = 'invoice.pdf'): Promise<void> {
  const clone = el.cloneNode(true) as HTMLElement;
  // Strip on-screen-only controls (buttons, toggles, hidden-on-print blocks).
  clone.querySelectorAll('.print-hidden, .print\\:hidden').forEach((node) => node.remove());

  const host = document.createElement('div');
  host.setAttribute('dir', 'rtl');
  host.style.cssText =
    `position:fixed;top:0;left:0;width:${RENDER_WIDTH_PX}px;background:#fff;color:#0f172a;` +
    'padding:16px;box-sizing:border-box;z-index:-1;pointer-events:none;' +
    "font-family:'Vazirmatn Variable','Vazirmatn',-apple-system,BlinkMacSystemFont,sans-serif;";
  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    if (document.fonts?.ready) await document.fonts.ready;

    const canvas = await html2canvas(host, {
      scale: 2,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
      windowWidth: RENDER_WIDTH_PX,
    });

    const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pageWidth - A4_MARGIN_MM * 2;
    const pxPerMm = canvas.width / imgWidth;
    const pageHeightPx = Math.floor((pageHeight - A4_MARGIN_MM * 2) * pxPerMm);

    let offsetPx = 0;
    while (offsetPx < canvas.height) {
      const sliceHeight = Math.min(pageHeightPx, canvas.height - offsetPx);
      const slice = document.createElement('canvas');
      slice.width = canvas.width;
      slice.height = sliceHeight;
      const sliceCtx = slice.getContext('2d');
      if (!sliceCtx) throw new Error('canvas context unavailable');
      sliceCtx.fillStyle = '#ffffff';
      sliceCtx.fillRect(0, 0, slice.width, slice.height);
      sliceCtx.drawImage(canvas, 0, offsetPx, canvas.width, sliceHeight, 0, 0, canvas.width, sliceHeight);

      if (offsetPx > 0) pdf.addPage();
      pdf.addImage(slice.toDataURL('image/png'), 'PNG', A4_MARGIN_MM, A4_MARGIN_MM, imgWidth, sliceHeight / pxPerMm);
      offsetPx += sliceHeight;
    }

    pdf.save(fileName);
  } finally {
    host.remove();
  }
}

/** Export the invoice sheet rendered inside the open invoice-detail modal as a PDF. */
export async function printInvoiceSheet(invoiceNumber = 'invoice'): Promise<void> {
  const scope = document.querySelector('.invoice-detail-modal') ?? document;
  const sheet = scope.querySelector('.invoice-print-sheet') as HTMLElement | null;
  if (!sheet) throw new Error('invoice sheet not found');
  const safeName = invoiceNumber.replace(/[^\w-]+/g, '_') || 'invoice';
  await printElement(sheet, `${safeName}.pdf`);
}
