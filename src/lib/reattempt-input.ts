import { addIstDays, validateReattemptDate } from './safety';
import type { DeliverySlot } from './types';

type DateIssue = NonNullable<ReturnType<typeof validateReattemptDate>['reason']> | 'AMBIGUOUS';

function asciiDigits(text: string): string {
  return text.replace(/[०-९௦-௯]/g, (digit) => String(digit.charCodeAt(0) - (digit >= '௦' ? 0x0BE6 : 0x0966)));
}

export function extractReattemptDate(text: string, now: Date): { date?: string; invalidReason?: DateIssue } {
  const input = asciiDigits(text);
  const candidates = new Set<string>();
  const calendarDate = (year: number, month: number, day: number) =>
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const relative = (days: number) => candidates.add(addIstDays(days, now).dateStr);

  for (const [, iso, day, , month, rawYear] of input.matchAll(
    /(?<![\p{L}\p{N}/-])(?:(\d{4}-\d{2}-\d{2})|(\d{1,2})([-/])(\d{1,2})\3(\d{4}|\d{2}))(?![\p{L}\p{N}/-])/gu,
  )) {
    const year = rawYear?.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
    candidates.add(iso || calendarDate(year, Number(month), Number(day)));
  }

  let unresolvedDay = false;
  for (const [, ordinal] of input.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi)) {
    const match = [0, 1, 2, 3].map((offset) => addIstDays(offset, now).dateStr)
      .find((date) => Number(date.slice(-2)) === Number(ordinal));
    if (match) candidates.add(match);
    else unresolvedDay = true;
  }

  const relativePhrases = /\b(day\s+after\s+tomorrow|parso|parson|day\s+after|tomorrow|kal|tmrw|tmr|today|aaj|right\s+now|abhi)\b|परसों|कल|आज|अभी|நாளை\s*மறுநாள்|நாளை|இன்று|இப்போ(?:தே)?/gi;
  for (const [phrase] of input.matchAll(relativePhrases)) {
    if (/day\s+after|parso|परसों|மறுநாள்/i.test(phrase)) relative(2);
    else if (/tomorrow|^kal$|^tmrw?$|कल|நாளை/i.test(phrase)) relative(1);
    else relative(0);
  }
  for (const [, days] of input.matchAll(/\bin\s+(\d{1,2})\s+days?\b/gi)) relative(Number(days));

  const sunday = /\b(sunday|ravivar|itvaar|itwar)\b|रविवार|इतवार|ஞாயிறு/i.test(input);
  const past = /\b(yesterday|last\s+week)\b/i.test(input);
  const tooFar = /\b(next\s+week|next\s+month|agle\s+hafte|agle\s+mahine)\b/i.test(input);
  const incompleteDate = !candidates.size && /(?<![\d/-])\d{1,2}[-/]\d{1,2}(?![\d/-])/.test(input);
  if (candidates.size > 1 || unresolvedDay || incompleteDate) return { invalidReason: 'AMBIGUOUS' };
  const [date] = candidates;
  if (date) {
    const { reason } = validateReattemptDate(date, now);
    if (reason) return { invalidReason: reason };
    if (sunday || past || tooFar) return { invalidReason: 'AMBIGUOUS' };
    return { date };
  }
  if (sunday) return { invalidReason: 'SUNDAY' };
  if (past) return { invalidReason: 'PAST' };
  if (tooFar) return { invalidReason: 'TOO_FAR' };
  return {};
}

export function extractReattemptSlot(text: string): { slot?: DeliverySlot; issue?: 'night' | 'ambiguous'; clock?: boolean } {
  const input = asciiDigits(text);
  const slots = new Set<DeliverySlot>();
  if (/\b(morning|subah|subha)\b|सुबह|காலை/i.test(input)) slots.add('morning');
  if (/\b(afternoon|dopahar|dopehar|noon|dophar)\b|दोपहर|மதியம்/i.test(input)) slots.add('afternoon');
  if (/\b(evening|shaam|sham)\b|शाम|மாலை/i.test(input)) slots.add('evening');
  const night = /\b(night|midnight|raat)\b|रात|இரவு/i.test(input);
  const times = [...input.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b|\b(\d{1,2}):(\d{2})\b/gi)];
  if (times.length > 1 || slots.size > 1 || (night && (times.length || slots.size))) return { issue: 'ambiguous' };
  if (night) return { issue: 'night' };
  const [named] = slots;
  if (!times.length) return { slot: named };

  const [, hour12, minutes12, period, hour24, minutes24] = times[0];
  const hour = Number(hour12 ?? hour24);
  const minutes = Number(minutes12 ?? minutes24 ?? 0);
  if (minutes > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return { issue: 'ambiguous' };
  if (!period && hour <= 12 && !named) return { issue: 'ambiguous' };
  const localHour = period ? hour % 12 + (period.toLowerCase() === 'p' ? 12 : 0) : hour;
  const slot = localHour < 5 || localHour >= 21 ? null : localHour < 12 ? 'morning' : localHour < 17 ? 'afternoon' : 'evening';
  if (!slot || (named && named !== slot)) return { issue: 'ambiguous' };
  return { slot, clock: true };
}
