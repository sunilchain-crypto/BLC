export async function downloadGstDocumentPdf(documentNumber: string, authToken: string): Promise<void> {
  const slug = documentNumber.replace(/\//g, '-');
  const res = await fetch(`/api/erp/invoices/${encodeURIComponent(slug)}.pdf?download=1`, {
    headers: { Authorization: `Bearer ${authToken}` }
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || err.error || 'Failed to download PDF document');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${slug}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
