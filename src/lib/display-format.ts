const ist = { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' } as const;
const timestamp = new Intl.DateTimeFormat('en-IN', { ...ist, day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat('en-IN', ist);
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function formatIst(iso: string, timeOnly = false): string {
  const date = Date.parse(iso);
  return Number.isFinite(date) ? `${(timeOnly ? clock : timestamp).format(date)} IST` : 'Unavailable';
}

export function formatInr(amount: number): string {
  return Number.isFinite(amount) ? rupees.format(amount) : 'Unavailable';
}
