import { getFontEmbedCSS, toJpeg } from 'html-to-image';
import { jsPDF } from 'jspdf';

const horizontalMargin = 10;
const verticalMargin = 12;

const loadPrintImage = async (image: HTMLImageElement) => {
    if (!image.src.startsWith('data:')) {
        const response = await fetch(image.src, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('Invoice image unavailable');
        const blob = await response.blob();
        image.src = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    }
    await image.decode();
};

export const exportInvoicePdf = async (invoice: HTMLElement, orderId: string) => {
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = pdf.internal.pageSize.getWidth() - 2 * horizontalMargin;
    const pageHeight = pdf.internal.pageSize.getHeight() - 2 * verticalMargin;
    const workspace = document.createElement('div');
    workspace.style.cssText = `position: fixed; inset-block-start: 0; left: -10000px; width: ${pageWidth}mm;`;
    workspace.setAttribute('aria-hidden', 'true');
    workspace.inert = true;
    const paper = invoice.cloneNode(true) as HTMLElement;
    paper.id = 'invoice-pdf';
    paper.classList.remove('print-no-price');
    paper.dir = getComputedStyle(invoice).direction;

    // Use the print-only content in the offscreen, fixed-width page.
    for (const element of paper.querySelectorAll<HTMLElement>('[class]')) {
        if (element.classList.contains('print:hidden')) {
            element.remove();
        } else if (element.classList.contains('print:block') || element.classList.contains('print:inline')) {
            element.classList.remove('hidden');
            element.style.display = element.classList.contains('print:block') ? 'block' : 'inline';
        }
    }

    const table = paper.querySelector('table');
    const body = table?.tBodies[0];
    if (!table || !body) throw new Error('Missing invoice table');
    const rows = Array.from(body.rows);
    body.replaceChildren();
    const totals = table.tFoot;
    totals?.remove();
    const dialog = paper.querySelector('.invoice-dialog');
    const footer = dialog?.querySelector('.print-footer-container');
    workspace.append(paper);
    document.body.append(workspace);

    try {
        await Promise.all([...Array.from(paper.querySelectorAll('img'), loadPrintImage), document.fonts.ready]);
        const fontEmbedCSS = await getFontEmbedCSS(paper, { fetchRequestInit: { signal: AbortSignal.timeout(10000) } });
        footer?.remove();

        const heightInMm = () => paper.getBoundingClientRect().height * pageWidth / paper.getBoundingClientRect().width;
        let pageCount = 0;
        const renderPage = async () => {
            const height = heightInMm();
            if (height > pageHeight) throw new Error('Invoice content exceeds a PDF page');
            const image = await toJpeg(paper, { fontEmbedCSS, backgroundColor: '#fff', pixelRatio: 3, quality: 0.96 });
            if (pageCount > 0) pdf.addPage();
            pdf.addImage(image, 'JPEG', horizontalMargin, verticalMargin, pageWidth, height);
            if (pageCount === 0) {
                paper.querySelector('.invoice-heading')?.remove();
                paper.querySelector('.print-header-container')?.remove();
            }
            pageCount += 1;
            body.replaceChildren();
        };

        for (const row of rows.slice(0, -1)) {
            body.append(row);
            if (heightInMm() > pageHeight) {
                row.remove();
                await renderPage();
                body.append(row);
            }
        }

        const lastRow = rows.at(-1);
        const appendFinalRows = () => {
            if (lastRow) body.append(lastRow);
            if (totals) table.append(totals);
            if (footer) dialog?.append(footer);
        };

        appendFinalRows();
        if (heightInMm() > pageHeight) {
            lastRow?.remove();
            totals?.remove();
            footer?.remove();
            await renderPage();
            appendFinalRows();
        }
        await renderPage();
    } finally {
        workspace.remove();
    }

    if (window.electronAPI?.saveInvoicePdf) {
        await window.electronAPI.saveInvoicePdf(orderId, pdf.output('arraybuffer'));
    } else {
        pdf.save(`VOGA-Invoice-${orderId}.pdf`);
    }
};
