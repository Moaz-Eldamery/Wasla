import type { LocalizedText } from '../../shared/clinic.views.js';
import type { StatisticsView } from './statistics.service.js';

/**
 * Statistics answers for the admin chatbot (KAN-52). The AI only chooses one of
 * these fixed queries; the numbers come from StatisticsService (the same code as
 * the statistics page) and the sentence from the fixed templates below, formatted
 * the way the page formats them, so the two always match.
 */
export type StatisticsMetric = 'VISITS' | 'AVERAGE_WAIT' | 'NO_SHOW_RATE' | 'ALL';

export interface StatisticsQuery {
  metric: StatisticsMetric;
  departmentId: string | null;
  dateFrom: string;
  dateTo: string;
}

/** The AI service's internal reply for a statistics question. */
export interface StatisticsQueryAnswer {
  status: 'STATISTICS_QUERY';
  language: 'ar' | 'en';
  query: StatisticsQuery;
}

/** The source every statistics answer cites. */
export const STATISTICS_SOURCE = {
  entryId: 'statistics',
  title: { en: 'Statistics page', ar: 'صفحة الإحصائيات' } satisfies LocalizedText,
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isStatisticsQueryAnswer(value: unknown): value is StatisticsQueryAnswer {
  if (typeof value !== 'object' || value === null) return false;
  const answer = value as Partial<StatisticsQueryAnswer>;
  const query = answer.query as Partial<StatisticsQuery> | undefined;
  return (
    answer.status === 'STATISTICS_QUERY' &&
    (answer.language === 'ar' || answer.language === 'en') &&
    typeof query === 'object' &&
    query !== null &&
    ['VISITS', 'AVERAGE_WAIT', 'NO_SHOW_RATE', 'ALL'].includes(query.metric ?? '') &&
    (query.departmentId === undefined ||
      query.departmentId === null ||
      typeof query.departmentId === 'string') &&
    typeof query.dateFrom === 'string' &&
    DAY.test(query.dateFrom) &&
    typeof query.dateTo === 'string' &&
    DAY.test(query.dateTo)
  );
}

const locale = (language: 'ar' | 'en') => (language === 'ar' ? 'ar-EG' : 'en-GB');

function day(date: string, language: 'ar' | 'en'): string {
  return new Intl.DateTimeFormat(locale(language), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00Z`));
}

const count = (value: number, language: 'ar' | 'en') =>
  new Intl.NumberFormat(locale(language)).format(value);

const TEXT = {
  en: {
    all: 'all clinical departments',
    heading: (dept: string, from: string, to: string) => `${dept}, ${from} to ${to}:`,
    visits: 'Completed visits',
    wait: 'Average wait (check-in to consultation)',
    minutes: (value: string) => `${value} min`,
    noShow: 'No-show rate',
    notAvailable: 'Not available',
  },
  ar: {
    all: 'كل الأقسام الإكلينيكية',
    heading: (dept: string, from: string, to: string) => `${dept}، من ${from} إلى ${to}:`,
    visits: 'الزيارات المكتملة',
    wait: 'متوسط الانتظار (من تسجيل الحضور إلى بدء الكشف)',
    minutes: (value: string) => `${value} د`,
    noShow: 'نسبة عدم الحضور',
    notAvailable: 'غير متاح',
  },
} as const;

/** The answer text for a query, from the statistics view the page would show. */
export function statisticsAnswerText(
  query: StatisticsQuery,
  view: StatisticsView,
  language: 'ar' | 'en',
): string {
  const t = TEXT[language];
  const department = query.departmentId
    ? view.departments.find((d) => d.id === query.departmentId)?.name[language]
    : undefined;
  const lines = [t.heading(department ?? t.all, day(view.from, language), day(view.to, language))];
  const { totals } = view;
  const show = (metric: StatisticsMetric) => query.metric === metric || query.metric === 'ALL';

  if (show('VISITS'))
    lines.push(`${t.visits}: ${totals.visits === null ? t.notAvailable : count(totals.visits, language)}`);
  if (show('AVERAGE_WAIT'))
    lines.push(
      `${t.wait}: ${
        totals.averageWaitMinutes === null
          ? t.notAvailable
          : t.minutes(count(Math.round(totals.averageWaitMinutes), language))
      }`,
    );
  if (show('NO_SHOW_RATE'))
    lines.push(
      `${t.noShow}: ${
        totals.noShowRate === null
          ? t.notAvailable
          : new Intl.NumberFormat(locale(language), {
              style: 'percent',
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }).format(totals.noShowRate)
      }`,
    );
  return lines.join('\n');
}
