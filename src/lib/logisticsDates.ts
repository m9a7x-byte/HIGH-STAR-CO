import { TIMEZONE } from './dateUtils.ts';

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE, dateStyle: 'short' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, timeStyle: 'medium', hourCycle: 'h23' });

export function logisticsDay(timestamp: string) {
    return dayFormat.format(new Date(timestamp));
}

export function logisticsTimestamp(day: string, existing?: string) {
    if (existing && logisticsDay(existing) === day) return existing;
    const time = timeFormat.format(existing ? new Date(existing) : new Date());
    return new Date(day + 'T' + time + '+03:00').toISOString();
}
