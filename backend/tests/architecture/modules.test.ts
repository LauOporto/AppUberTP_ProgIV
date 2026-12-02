import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { COMMAND_TYPES, EVENT_TYPES, ROUTES } from '../../src/shared/messaging/contracts.js';

/**
 * MONOLITO MODULAR (Tema 1 del parcial, ADR 0012): reglas de frontera verificadas en cada corrida de tests (y en
 * CI). Si alguien "toma un atajo" (importa el interior de otro módulo o consulta su tabla), el build se rompe.
 *
 *  1. Desde afuera, un módulo se usa SOLO por su index.ts (API pública).
 *  2. Un módulo no importa a otro módulo ni al núcleo de viajes: se comunican por mensajes (shared/messaging).
 *  3. Propiedad de datos: cada tabla tiene UN dueño. Nadie más la lee ni la escribe.
 *  4. Cada comando tiene exactamente un destinatario.
 */
const SRC = fileURLToPath(new URL('../../src', import.meta.url));

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

const files = filesUnder(SRC).map(file => ({
  file: path.relative(SRC, file).replaceAll('\\', '/'),
  code: fs.readFileSync(file, 'utf8')
}));

const importsOf = (code: string) => [...code.matchAll(/from\s+'([^']+)'/g)].map(match => match[1]);
/** Ruta del import resuelta respecto de src/ (solo imports relativos). */
const resolved = (file: string, specifier: string) =>
  specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) : specifier;

const MODULES = ['payments', 'notifications'];

/** Tablas y su dueño. Lo que no está acá es del núcleo de viajes (rides, offers, drivers, users...). */
const TABLE_OWNERS: Record<string, string> = {
  payments: 'modules/payments/',
  receipts: 'modules/notifications/'
};

const sqlTouches = (code: string, table: string) => new RegExp(`\\b(FROM|JOIN|INTO|UPDATE|TABLE)\\s+${table}\\b`, 'i').test(code);

describe('Monolito modular: fronteras entre módulos', () => {
  it('el test realmente lee el código (y detecta una violación de ejemplo)', () => {
    expect(files.length).toBeGreaterThan(80);
    expect(sqlTouches('SELECT * FROM payments p JOIN rides r', 'payments')).toBe(true);
    expect(resolved('application/x.ts', '../modules/payments/domain/payment.js')).toBe('modules/payments/domain/payment.js');
  });

  it.each(MODULES)('desde afuera, el módulo %s se usa solo por su index.ts', module => {
    const violations = files
      .filter(({ file }) => !file.startsWith(`modules/${module}/`))
      .flatMap(({ file, code }) =>
        importsOf(code)
          .map(specifier => resolved(file, specifier))
          .filter(target => target.startsWith(`modules/${module}/`) && target !== `modules/${module}/index.js`)
          .map(target => `${file} → ${target}`)
      );
    expect(violations).toEqual([]);
  });

  it.each(MODULES)('el módulo %s no importa otros módulos ni el núcleo de viajes (se comunica por mensajes)', module => {
    const forbidden = ['application/', 'domain/rides/', 'domain/drivers/', 'domain/users/', ...MODULES.filter(m => m !== module).map(m => `modules/${m}/`)];
    const violations = files
      .filter(({ file }) => file.startsWith(`modules/${module}/`))
      .flatMap(({ file, code }) =>
        importsOf(code)
          .map(specifier => resolved(file, specifier))
          .filter(target => forbidden.some(prefix => target.startsWith(prefix)))
          .map(target => `${file} → ${target}`)
      );
    expect(violations).toEqual([]);
  });

  it.each(Object.entries(TABLE_OWNERS))('la tabla %s solo la toca su módulo dueño', (table, owner) => {
    const intruders = files.filter(({ file, code }) => !file.startsWith(owner) && sqlTouches(code, table)).map(({ file }) => file);
    expect(intruders).toEqual([]);
  });

  it('los módulos no consultan las tablas del núcleo de viajes', () => {
    const coreTables = ['rides', 'ride_offers', 'drivers', 'users', 'fare_config', 'ride_status_history'];
    const violations = files
      .filter(({ file }) => file.startsWith('modules/'))
      .flatMap(({ file, code }) => coreTables.filter(table => sqlTouches(code, table)).map(table => `${file} → ${table}`));
    expect(violations).toEqual([]);
  });

  it('cada comando tiene exactamente UN destinatario; cada evento, uno o más', () => {
    for (const type of COMMAND_TYPES) expect(ROUTES[type], type).toHaveLength(1);
    for (const type of EVENT_TYPES) expect(ROUTES[type].length, type).toBeGreaterThanOrEqual(1);
  });

  it('los casos de uso de viajes ya no conocen al proveedor de pagos (el cobro se pide por un evento)', () => {
    const useCases = files.filter(({ file }) => file.startsWith('application/use-cases/'));
    expect(useCases.filter(({ code }) => /PaymentProvider|paymentGateway|charge\(/.test(code)).map(({ file }) => file)).toEqual([]);
  });
});
