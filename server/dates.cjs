'use strict';

const { Temporal } = require('@js-temporal/polyfill');

const TIME_ZONE = 'America/Sao_Paulo';

function parseDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new RangeError('Data deve estar no formato YYYY-MM-DD');
  }
  const parsed = Temporal.PlainDate.from(date, { overflow: 'reject' });
  if (parsed.toString() !== date) throw new RangeError('Data inválida');
  return parsed;
}

function dayBounds(date) {
  const day = parseDate(date);
  const nextDay = day.add({ days: 1 });
  const dayStart = day.toZonedDateTime({ timeZone: TIME_ZONE, plainTime: '00:00' }).toInstant();
  const dayEnd = nextDay.toZonedDateTime({ timeZone: TIME_ZONE, plainTime: '00:00' }).toInstant();
  return { date: day.toString(), dayStart: dayStart.toString(), dayEnd: dayEnd.toString() };
}

function dateAtInstant(instant) {
  return Temporal.Instant.from(instant).toZonedDateTimeISO(TIME_ZONE).toPlainDate().toString();
}

function secondOfDay(instant) {
  const local = Temporal.Instant.from(instant).toZonedDateTimeISO(TIME_ZONE);
  return local.hour * 3600 + local.minute * 60 + local.second;
}

module.exports = { TIME_ZONE, parseDate, dayBounds, dateAtInstant, secondOfDay };
