import { format } from 'date-fns';
import { jobSiteAddress } from './jobGeo';
import {
  formatMoney,
  getContractBase,
  getJobPaymentSummary,
  getScheduleItemTotal,
  inferDueTypeFromLabel,
  matchesStandard4060Template,
  resolvePaymentScheduleForCommission,
  sumChangeOrdersForFinal,
} from './paymentSchedule';

export const CALENDAR_BENCH_PRINT_STORAGE_KEY = 'paarth.calendar-bench.print';

export type CalendarBenchPrintRow = {
  jobTitle: string;
  customerName: string;
  address: string;
  depositDate: string;
  scheduleShort: string;
  scheduleDetail: string;
  payments: string;
  lastPaymentDate: string;
  total: string;
  startDate: string;
  finishDate: string;
  who: string;
};

export type CalendarBenchPrintData = {
  printedAt: string;
  hideSensitive: boolean;
  /** Jobs ready to schedule (blank start / finish / who for handwriting). */
  rows: CalendarBenchPrintRow[];
  /** Jobs already on the calendar with installer + dates filled in. */
  scheduledRows: CalendarBenchPrintRow[];
};

type JobLike = Record<string, unknown>;

type ScheduleLike = {
  startDate?: unknown;
  endDate?: unknown;
  installer?: unknown;
  installers?: unknown;
  entries?: Array<{
    startDate?: unknown;
    endDate?: unknown;
    installer?: unknown;
  }>;
};

function formatSheetDate(value: unknown): string {
  if (!value) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return format(value, 'M/d/yyyy');
  }
  const raw = String(value).trim();
  // Date-only ISO strings parse as UTC midnight; force local midnight so the day stays put.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(`${raw}T00:00:00`)
    : new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  return format(date, 'M/d/yyyy');
}

function formatPaymentStructure(job: JobLike, hideSensitive: boolean) {
  const schedule = resolvePaymentScheduleForCommission(job);
  const items = schedule.items || [];
  if (!items.length) {
    return { short: '—', detail: '' };
  }
  const is4060 =
    schedule.type === 'standard_40_60' ||
    matchesStandard4060Template(items) ||
    (items.length === 2 && Number(items[0]?.percentage) === 40 && Number(items[1]?.percentage) === 60);

  if (is4060) {
    return { short: '40 / 60', detail: 'Deposit 40% · Final 60%' };
  }

  const contractBase = getContractBase(job);
  const coAddedToFinal = sumChangeOrdersForFinal(job);
  const percents = items.map((item) => Number(item.percentage));
  const allPercents = percents.every((n) => Number.isFinite(n) && n > 0);
  const short = allPercents ? percents.map((n) => String(n)).join(' / ') : `${items.length} payments`;
  const detail = items
    .map((item) => {
      const label = String(item.label || 'Payment').trim() || 'Payment';
      const pct = Number(item.percentage);
      if (Number.isFinite(pct) && pct > 0) return `${label} ${pct}%`;
      const amount = getScheduleItemTotal(item, contractBase, coAddedToFinal);
      return hideSensitive ? label : `${label} ${formatMoney(amount)}`;
    })
    .join(' · ');
  return { short, detail };
}

function paidItems(job: JobLike) {
  const schedule = resolvePaymentScheduleForCommission(job);
  return (schedule.items || [])
    .filter((item) => item?.status === 'paid')
    .map((item) => {
      const due = item.dueType || inferDueTypeFromLabel(item.label);
      return {
        label: String(item.label || (due === 'deposit' ? 'Deposit' : 'Payment')).trim() || 'Payment',
        dueType: due,
        paidAt: item.paidAt || null,
        dateLabel: formatSheetDate(item.paidAt),
      };
    });
}

function customerName(job: JobLike) {
  return job?.customerId && typeof job.customerId === 'object'
    ? String((job.customerId as { name?: string }).name || '').trim()
    : '';
}

function sortJobsByCustomer(jobs: JobLike[]) {
  return [...jobs].sort((a, b) => {
    const customerA = String(customerName(a) || a?.title || '');
    const customerB = String(customerName(b) || b?.title || '');
    const byCustomer = customerA.localeCompare(customerB, undefined, { sensitivity: 'base' });
    if (byCustomer !== 0) return byCustomer;
    return String(a?.title || '').localeCompare(String(b?.title || ''), undefined, { sensitivity: 'base' });
  });
}

function baseRow(
  job: JobLike,
  hideSensitive: boolean,
  assignment: { startDate: string; finishDate: string; who: string } = {
    startDate: '',
    finishDate: '',
    who: '',
  },
): CalendarBenchPrintRow {
  const paid = paidItems(job);
  const deposit = paid.find((item) => item.dueType === 'deposit');
  const lastPaid = [...paid].reverse().find((item) => item.dateLabel) || paid[paid.length - 1];
  const summary = getJobPaymentSummary(job);
  const structure = formatPaymentStructure(job, hideSensitive);
  return {
    jobTitle: String(job?.title || 'Untitled job').trim() || 'Untitled job',
    customerName: customerName(job) || 'Unknown',
    address: jobSiteAddress(job),
    depositDate: deposit?.dateLabel || '',
    scheduleShort: structure.short,
    scheduleDetail: structure.detail,
    payments: paid.length
      ? paid.map((item) => (item.dateLabel ? `${item.label} ${item.dateLabel}` : item.label)).join(' · ')
      : '',
    lastPaymentDate: lastPaid?.dateLabel || '',
    total: hideSensitive ? 'Locked' : formatMoney(summary.jobTotal),
    startDate: assignment.startDate,
    finishDate: assignment.finishDate,
    who: assignment.who,
  };
}

/** One print row per installer/date assignment on a scheduled job. */
export function scheduleAssignments(job: JobLike): Array<{ startDate: string; finishDate: string; who: string }> {
  const schedule = (job?.schedule || {}) as ScheduleLike;
  const entries = Array.isArray(schedule.entries) ? schedule.entries : [];

  if (entries.length > 0) {
    const fromEntries = entries
      .filter((entry) => entry?.startDate)
      .map((entry) => ({
        startDate: formatSheetDate(entry.startDate),
        finishDate: formatSheetDate(entry.endDate || entry.startDate),
        who: String(entry.installer || '').trim(),
      }));
    if (fromEntries.length > 0) return fromEntries;
  }

  const installers =
    Array.isArray(schedule.installers) && schedule.installers.length > 0
      ? schedule.installers.map((name) => String(name || '').trim()).filter(Boolean)
      : schedule.installer
        ? [String(schedule.installer).trim()].filter(Boolean)
        : [];

  if (!schedule.startDate) {
    return [{ startDate: '', finishDate: '', who: installers.join(', ') }];
  }

  if (installers.length === 0) {
    return [
      {
        startDate: formatSheetDate(schedule.startDate),
        finishDate: formatSheetDate(schedule.endDate || schedule.startDate),
        who: '',
      },
    ];
  }

  return installers.map((installer) => ({
    startDate: formatSheetDate(schedule.startDate),
    finishDate: formatSheetDate(schedule.endDate || schedule.startDate),
    who: installer,
  }));
}

function sortScheduledRows(rows: CalendarBenchPrintRow[]) {
  return [...rows].sort((a, b) => {
    const byStart = a.startDate.localeCompare(b.startDate, undefined, { numeric: true });
    if (byStart !== 0) return byStart;
    const byWho = a.who.localeCompare(b.who, undefined, { sensitivity: 'base' });
    if (byWho !== 0) return byWho;
    return a.customerName.localeCompare(b.customerName, undefined, { sensitivity: 'base' });
  });
}

export function buildCalendarBenchPrintData(
  jobs: Array<JobLike> = [],
  {
    hideSensitive = false,
    scheduledJobs = [],
  }: { hideSensitive?: boolean; scheduledJobs?: Array<JobLike> } = {},
): CalendarBenchPrintData {
  const rows = sortJobsByCustomer(jobs).map((job) => baseRow(job, hideSensitive));

  const scheduledRows = sortScheduledRows(
    sortJobsByCustomer(scheduledJobs).flatMap((job) =>
      scheduleAssignments(job).map((assignment) => baseRow(job, hideSensitive, assignment)),
    ),
  );

  return {
    printedAt: format(new Date(), 'EEE, MMM d, yyyy'),
    hideSensitive,
    rows,
    scheduledRows,
  };
}

export function writeCalendarBenchPrintData(data: CalendarBenchPrintData) {
  const json = JSON.stringify(data);
  sessionStorage.setItem(CALENDAR_BENCH_PRINT_STORAGE_KEY, json);
  localStorage.setItem(CALENDAR_BENCH_PRINT_STORAGE_KEY, json);
}

export function readCalendarBenchPrintData(): CalendarBenchPrintData | null {
  const raw =
    sessionStorage.getItem(CALENDAR_BENCH_PRINT_STORAGE_KEY) ||
    localStorage.getItem(CALENDAR_BENCH_PRINT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CalendarBenchPrintData;
    return {
      ...parsed,
      rows: Array.isArray(parsed.rows) ? parsed.rows : [],
      scheduledRows: Array.isArray(parsed.scheduledRows) ? parsed.scheduledRows : [],
    };
  } catch {
    return null;
  }
}
