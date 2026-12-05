import { describe, expect, it } from 'vitest';
import { formatProgressPercent } from '../flightProgress.ts';
import { buildPushPayload, parseDeclarativePushPayload } from '../push.ts';
import { BCP47_BY_LOCALE, es, formatRegionName, fr, getMessages, LOCALES, resolveLocale } from './index.ts';

function collectShape(node: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof node === 'function') {
    out.set(prefix, `fn(${node.length})`);
    return out;
  }
  if (Array.isArray(node)) {
    out.set(prefix, `array(${node.length})`);
    node.forEach((item, i) => {
      for (const [k, v] of collectShape(item, `${prefix}[${i}]`)) out.set(k, v);
    });
    return out;
  }
  if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      for (const [k, v] of collectShape(val, path)) out.set(k, v);
    }
    return out;
  }
  out.set(prefix, typeof node);
  return out;
}

function collectStrings(node: unknown, prefix = ''): Array<[string, string]> {
  if (typeof node === 'string') return [[prefix, node]];
  if (Array.isArray(node)) return node.flatMap((item, i) => collectStrings(item, `${prefix}[${i}]`));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([k, v]) => collectStrings(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

describe('i18n FR/ES parity', () => {
  it('has identical key trees, array lengths, and function signatures in fr and es', () => {
    const frShape = collectShape(fr);
    const esShape = collectShape(es);
    const onlyInFr = [...frShape.keys()].filter((k) => !esShape.has(k));
    const onlyInEs = [...esShape.keys()].filter((k) => !frShape.has(k));
    expect(onlyInFr, `Keys present in fr but missing in es: ${onlyInFr.join(', ')}`).toEqual([]);
    expect(onlyInEs, `Keys present in es but missing in fr: ${onlyInEs.join(', ')}`).toEqual([]);
    for (const [path, frKind] of frShape) {
      expect(esShape.get(path), `Type mismatch at ${path}`).toBe(frKind);
    }
  });

  it('has no empty strings in either language', () => {
    for (const locale of LOCALES) {
      for (const [path, value] of collectStrings(getMessages(locale))) {
        expect(value.trim().length, `${locale}.${path} must not be empty`).toBeGreaterThan(0);
      }
    }
  });

  it('produces valid localized strings and plurals for every dynamic formatter in fr and es', () => {
    for (const locale of LOCALES) {
      const m = getMessages(locale);
      expect(m.app.pageTitle(m.flights.title)).toContain('Flaps');
      expect(m.format.duration(8, 5)).toContain('05');
      expect(m.format.speedKt('485')).toBe('485 kt');

      for (const n of [0, 1, 2, 5]) {
        expect(m.flights.flapCountLabel(n)).toContain(String(n));
        expect(m.flights.tabUpcoming(n)).toContain(`(${n})`);
        expect(m.flights.tabPast(n)).toContain(`(${n})`);
        expect(m.globe.tripsSummary(n, n)).toContain(String(n));
        expect(m.globe.srSummary(n, n)).toContain(String(n));
        expect(m.passport.flapCountLabel(n)).toContain(String(n));
        expect(m.passport.cancelledNote(n)).toContain(String(n));
        expect(m.passport.activeNote(n)).toContain(String(n));
        expect(m.passport.unlocalizedNote(n)).toContain(String(n));
        expect(m.passport.airlineFlights(n)).toContain(String(n));
        expect(m.passport.exportIcsLabel(n)).toContain('.ics');
      }

      // French: 0 is singular; Spanish: 0 is plural, 1 is singular.
      expect(fr.flights.flapCountLabel(0)).toBe('0 vol au carnet');
      expect(fr.flights.flapCountLabel(1)).toBe('1 vol au carnet');
      expect(fr.flights.flapCountLabel(2)).toBe('2 vols au carnet');
      expect(es.flights.flapCountLabel(0)).toBe('0 vuelos en el cuaderno');
      expect(es.flights.flapCountLabel(1)).toBe('1 vuelo en el cuaderno');
      expect(es.flights.flapCountLabel(2)).toBe('2 vuelos en el cuaderno');
      expect(fr.passport.exportIcsLabel(0)).toBe('Télécharger le calendrier au format iCal (.ics)');
      expect(fr.passport.exportIcsLabel(1)).toBe('Télécharger le calendrier de 1 vol au format iCal (.ics)');
      expect(es.passport.exportIcsLabel(0)).toBe('Descargar el calendario en formato iCal (.ics)');
      expect(es.passport.exportIcsLabel(1)).toBe('Descargar el calendario de 1 vuelo en formato iCal (.ics)');

      expect(m.flights.addedBanner('AF1234')).toContain('AF1234');
      expect(m.flights.deletedBanner('AF1234')).toContain('AF1234');
      expect(m.flights.deleteButton('AF1234')).toContain('AF1234');
      expect(m.flights.terminalShort('2E')).toBe('T2E');
      expect(m.flights.terminalShort('T4')).toBe('T4');
      expect(m.flights.gateShort('K42')).toContain('K42');
      expect(m.flights.liveProgress('32 %')).toContain('32 %');
      expect(m.flights.dayOffsetLabel(-1).length).toBeGreaterThan(0);
      expect(m.flights.dayOffsetLabel(1).length).toBeGreaterThan(0);
      expect(m.flights.dayOffsetLabel(2).length).toBeGreaterThan(0);
      expect(m.flights.dayOffsetLabel(0)).toBe('');
      expect(m.flights.status.delayed(25)).toContain('+25');
      expect(m.flights.status.diverted('BOS')).toContain('BOS');

      expect(m.addFlight.lookupFound('CDG', 'JFK', 'Air France')).toContain('Air France');
      expect(m.addFlight.lookupFound('CDG', 'JFK', null)).toContain('CDG');
      expect(m.addFlight.departureTimeLabel('CDG')).toContain('CDG');
      expect(m.addFlight.departureTimeLabel(null).length).toBeGreaterThan(0);
      expect(m.addFlight.arrivalTimeLabel('JFK')).toContain('JFK');
      expect(m.addFlight.arrivalTimeLabel(null).length).toBeGreaterThan(0);

      expect(m.boardingPass.imported('AF834', 'CDG → JFK', '15 juin', '12A')).toContain('12A');
      expect(m.boardingPass.imported('AF834', 'CDG → JFK', '15 juin', '')).not.toContain('siège');
      expect(m.boardingPass.multiLegNote(2)).toContain('2');
      expect(m.boardingPass.errors.invalid(m.boardingPass.errors.invalidFields.from)).toContain(
        m.boardingPass.errors.invalidFields.from,
      );

      expect(m.globe.planeLabel('AF1234', true)).toContain('AF1234');
      expect(m.globe.planeLabel('AF1234', false)).toContain('AF1234');
      expect(m.globe.yearFilterActive(2026)).toContain('2026');
      expect(m.globe.flight.distanceFlown('1 000 km', '2 000 km')).toContain('1 000 km');
      expect(m.globe.flight.distanceTotal('3 000 km')).toContain('3 000 km');
      expect(m.globe.flight.liveUpdated('14:32')).toContain('14:32');
      expect(m.globe.flight.delayValue(20)).toBe('+20 min');
      expect(m.globe.flight.delayValue(-5)).toBe('−5 min');
      expect(m.globe.flight.scheduledTime('11:00')).toContain('11:00');
      expect(m.globe.weather.observed('14:50')).toBe('METAR 14:50 UTC');
      expect(m.globe.weather.wind(270, 12, 21)).toContain('270°');
      expect(m.globe.weather.wind(null, 5, null)).toContain('5 kt');
      expect(m.globe.weather.temperature(-4)).toBe('−4 °C');
      expect(m.globe.weather.temperature(18)).toBe('18 °C');

      expect(m.passport.mapLabel(2026)).toContain('2026');
      expect(m.passport.mapSummary(2026, 1, 2, '5 837 km')).toContain('2026');
      expect(m.passport.mapSummary(2026, 5, 8, '35 186 km')).toContain('35 186 km');
      expect(m.passport.shareTitle(2026)).toContain('2026');
      expect(m.passport.shareText(2026, '35 186 km')).toContain('35 186 km');
      expect(m.passport.shareFileName(2026)).toMatch(/\.png$/);
      expect(m.passport.earthLaps('0,88', false)).toContain('0,88');
      expect(m.passport.earthLaps('2,5', true)).toContain('2,5');
      expect(m.passport.airportVisits(1)).toContain('1');
      expect(m.passport.airportVisits(4)).toContain('4');

      expect(m.push.landingBody('JFK')).toContain('JFK');
      expect(m.push.divertedBody('BOS')).toContain('BOS');
      expect(m.push.delaySuffix(25)).toContain('+25');
    }
  });
});

describe('locale resolution, region names and localized shared helpers', () => {
  it('resolves explicit preferences and browser language lists', () => {
    expect(resolveLocale('es', ['fr-FR'])).toBe('es');
    expect(resolveLocale('fr', ['es-ES'])).toBe('fr');
    expect(resolveLocale('auto', ['es-MX', 'en-US'])).toBe('es');
    expect(resolveLocale('auto', ['en-US', 'es-ES'])).toBe('es');
    expect(resolveLocale('auto', ['fr-CA', 'es-ES'])).toBe('fr');
    expect(resolveLocale('auto', ['en-US', 'de-DE'])).toBe('fr');
    expect(resolveLocale('auto', [])).toBe('fr');
    expect(BCP47_BY_LOCALE).toEqual({ fr: 'fr-FR', es: 'es-ES' });
  });

  it('formats ISO-2 region codes in fr and es and falls back safely', () => {
    expect(formatRegionName('ES', 'fr')).toBe('Espagne');
    expect(formatRegionName('FR', 'es')).toBe('Francia');
    expect(formatRegionName('invalid', 'fr')).toBe('INVALID');
  });

  it('localizes progress percent and declarative push payloads', () => {
    expect(formatProgressPercent(0.32, 'fr')).toBe('32\u202F%');
    expect(formatProgressPercent(0.32, 'es')).toBe('32\u00A0%');

    const snapshot = {
      id: 'f1',
      flightNumber: 'IB6251',
      flightDate: '2026-06-15',
      originIata: 'MAD',
      destinationIata: 'JFK',
      divertedToIata: 'BOS',
      status: 'diverted' as const,
      delayMinutes: 25,
    };
    const payloadEs = buildPushPayload(snapshot, 'landing', 'https://flaps.example', 'es');
    expect(payloadEs.notification.lang).toBe('es');
    expect(payloadEs.notification.body).toBe('Aterrizado en BOS (desviado) · Retraso +25 min');
    expect(parseDeclarativePushPayload(payloadEs, 'https://flaps.example')?.notification.lang).toBe('es');
  });
});
