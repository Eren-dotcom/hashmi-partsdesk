import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { amountInWords, formatINR, locationLabel } from './utils';

export async function shareHtmlPdf(html: string, title = 'document') {
  try {
    const { uri } = await Print.printToFileAsync({ html, base64: false });
    if (Platform.OS === 'web') {
      // Open print dialog on web
      if (typeof window !== 'undefined') {
        const w = window.open('', '_blank');
        if (w) {
          w.document.write(html);
          w.document.close();
          setTimeout(() => w.print(), 300);
        }
      }
      return uri;
    }
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        dialogTitle: title,
        UTI: 'com.adobe.pdf',
      });
    } else {
      await Print.printAsync({ html });
    }
    return uri;
  } catch (e) {
    // Fallback: try print
    try {
      await Print.printAsync({ html });
    } catch {
      throw e;
    }
  }
}

export function buildInvoiceHtml(opts: {
  shop: { shop_name: string; address: string; phone: string; gstin: string; upi_id: string };
  invoice: any;
  items: any[];
  upiQrDataUrl?: string;
}): string {
  const { shop, invoice, items, upiQrDataUrl } = opts;
  const rows = items
    .map(
      (it, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(it.name)}<br/><small>${esc(it.sku || '')} ${it.hsn ? 'HSN:' + esc(it.hsn) : ''}</small></td>
        <td style="text-align:right">${it.qty}</td>
        <td style="text-align:right">${Number(it.rate).toFixed(2)}</td>
        <td style="text-align:right">${Number(it.discount || 0).toFixed(2)}</td>
        <td style="text-align:right">${Number(it.gst_percent || 0)}%</td>
        <td style="text-align:right">${Number(it.amount).toFixed(2)}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
  <style>
    body{font-family:Helvetica,Arial,sans-serif;color:#1a1a1a;padding:24px;}
    h1{margin:0;color:#E67E00} .muted{color:#666;font-size:12px}
    table{width:100%;border-collapse:collapse;margin-top:16px}
    th,td{border-bottom:1px solid #ddd;padding:8px;font-size:12px;text-align:left}
    th{background:#f5f0e6}
    .totals{margin-top:16px;width:280px;margin-left:auto}
    .totals td{border:none;padding:4px 8px}
    .grand{font-size:16px;font-weight:bold;color:#E67E00}
    .badge{display:inline-block;padding:4px 10px;border-radius:12px;background:#eee;font-size:11px}
  </style></head><body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start">
    <div>
      <h1>${esc(shop.shop_name || 'Hashmi')}</h1>
      <div class="muted">${esc(shop.address || '')}</div>
      <div class="muted">Phone: ${esc(shop.phone || '—')} ${shop.gstin ? '| GSTIN: ' + esc(shop.gstin) : ''}</div>
    </div>
    <div style="text-align:right">
      <div style="font-size:18px;font-weight:bold">TAX INVOICE</div>
      <div>${esc(invoice.invoice_no)}</div>
      <div class="muted">${new Date(invoice.created_at).toLocaleString('en-IN')}</div>
      <div class="badge">${esc(invoice.payment_status)}</div>
    </div>
  </div>
  <div style="margin-top:16px;padding:12px;background:#f7f1e5;border-radius:8px">
    <strong>Bill To:</strong> ${esc(invoice.customer_name || 'Walk-in')}<br/>
    <span class="muted">${esc(invoice.customer_phone || '')} ${invoice.customer_gstin ? '| ' + esc(invoice.customer_gstin) : ''}</span>
  </div>
  <table>
    <thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Rate</th><th>Disc</th><th>GST</th><th>Amount</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">No items</td></tr>'}</tbody>
  </table>
  <table class="totals">
    <tr><td>Subtotal</td><td style="text-align:right">${formatINR(invoice.subtotal, 2)}</td></tr>
    <tr><td>Discount</td><td style="text-align:right">${formatINR(invoice.discount, 2)}</td></tr>
    ${
      invoice.is_interstate
        ? `<tr><td>IGST</td><td style="text-align:right">${formatINR(invoice.igst, 2)}</td></tr>`
        : `<tr><td>CGST</td><td style="text-align:right">${formatINR(invoice.cgst, 2)}</td></tr>
           <tr><td>SGST</td><td style="text-align:right">${formatINR(invoice.sgst, 2)}</td></tr>`
    }
    <tr class="grand"><td>Grand Total</td><td style="text-align:right">${formatINR(invoice.grand_total, 2)}</td></tr>
    <tr><td>Paid</td><td style="text-align:right">${formatINR(invoice.paid_amount, 2)}</td></tr>
  </table>
  <p class="muted"><em>${amountInWords(invoice.grand_total)}</em></p>
  ${
    upiQrDataUrl && shop.upi_id
      ? `<div style="margin-top:20px;text-align:center">
          <img src="${upiQrDataUrl}" width="140" height="140"/>
          <div class="muted">UPI: ${esc(shop.upi_id)} · Pay ${formatINR(Math.max(0, invoice.grand_total - invoice.paid_amount), 2)}</div>
        </div>`
      : ''
  }
  <p class="muted" style="margin-top:32px;text-align:center">Thank you for your business — ${esc(shop.shop_name || 'Hashmi')}</p>
  </body></html>`;
}

export function buildLabelSheetHtml(
  items: Array<{
    name: string;
    sku: string;
    selling_price: number;
    rack?: string;
    shelf?: string;
    bin?: string;
    qrDataUrl?: string;
  }>,
  opts?: { shelfMode?: boolean }
): string {
  const cards = items
    .map((it) => {
      if (opts?.shelfMode) {
        return `<div class="label shelf">
          <div class="loc">${esc(locationLabel(it.rack, it.shelf, it.bin))}</div>
          <div class="name">${esc(it.name)}</div>
          <div class="sku">${esc(it.sku)}</div>
        </div>`;
      }
      return `<div class="label">
        ${it.qrDataUrl ? `<img src="${it.qrDataUrl}" width="72" height="72"/>` : ''}
        <div class="meta">
          <div class="name">${esc(it.name)}</div>
          <div class="sku">${esc(it.sku)}</div>
          <div class="loc">${esc(locationLabel(it.rack, it.shelf, it.bin))}</div>
          <div class="price">${formatINR(it.selling_price)}</div>
        </div>
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
  <style>
    body{font-family:Helvetica,Arial,sans-serif;padding:12px}
    .grid{display:flex;flex-wrap:wrap;gap:10px}
    .label{width:240px;border:1px solid #333;border-radius:8px;padding:10px;display:flex;gap:10px;align-items:center;page-break-inside:avoid}
    .label.shelf{width:180px;display:block;text-align:center;background:#111;color:#fff}
    .name{font-weight:bold;font-size:12px}
    .sku,.loc{font-size:10px;color:#444}
    .shelf .loc{color:#F5A623;font-size:16px;font-weight:bold}
    .shelf .name,.shelf .sku{color:#ddd}
    .price{font-size:14px;font-weight:bold;color:#E67E00;margin-top:4px}
  </style></head><body><div class="grid">${cards}</div></body></html>`;
}

export function buildEarningsHtml(periodLabel: string, stats: any, shopName: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
  <style>body{font-family:Helvetica,Arial,sans-serif;padding:24px;color:#111}
  h1{color:#E67E00} table{width:100%;border-collapse:collapse;margin-top:16px}
  td{padding:8px;border-bottom:1px solid #eee}</style></head><body>
  <h1>${esc(shopName)} — Earnings</h1>
  <p>Period: ${esc(periodLabel)}</p>
  <table>
    <tr><td>Total Sales</td><td style="text-align:right">${formatINR(stats.sales, 2)}</td></tr>
    <tr><td>Net Earning / Profit</td><td style="text-align:right">${formatINR(stats.netEarning, 2)}</td></tr>
    <tr><td>Cash Collected</td><td style="text-align:right">${formatINR(stats.cash, 2)}</td></tr>
    <tr><td>UPI Collected</td><td style="text-align:right">${formatINR(stats.upi, 2)}</td></tr>
    <tr><td>Bank Collected</td><td style="text-align:right">${formatINR(stats.bank, 2)}</td></tr>
    <tr><td>Pending Udhaar</td><td style="text-align:right">${formatINR(stats.udhaar, 2)}</td></tr>
    <tr><td>GST Collected (not earning)</td><td style="text-align:right">${formatINR(stats.gst, 2)}</td></tr>
    <tr><td>Returns Deducted</td><td style="text-align:right">${formatINR(stats.returns, 2)}</td></tr>
    <tr><td>Invoice Count</td><td style="text-align:right">${stats.invoiceCount}</td></tr>
    <tr><td>Average Bill</td><td style="text-align:right">${formatINR(stats.averageBill, 2)}</td></tr>
  </table>
  </body></html>`;
}

function esc(s: any): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function makeQrDataUrl(text: string): Promise<string> {
  try {
    // qrcode works in node/metro bundler
    const QRCode = require('qrcode');
    return await QRCode.toDataURL(text || ' ', {
      margin: 1,
      width: 200,
      color: { dark: '#000000', light: '#ffffff' },
    });
  } catch {
    return '';
  }
}

export function buildUpiUri(upiId: string, name: string, amount: number, note: string): string {
  const params = new URLSearchParams({
    pa: upiId,
    pn: name || 'Hashmi',
    am: Math.max(0, amount).toFixed(2),
    cu: 'INR',
    tn: note || 'Invoice payment',
  });
  return `upi://pay?${params.toString()}`;
}
