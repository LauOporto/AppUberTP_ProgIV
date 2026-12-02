import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { SEED_PASSWORD } from './env';

/**
 * Atajos contra la API REST para PREPARAR escenarios (no para verificar): cuando un test valida la pantalla del
 * operador, no tiene sentido recorrer a mano todo el flujo del chofer. Lo que se verifica siempre se mira en la UI.
 *
 * Los POST que el backend trata como idempotentes (pedir viaje, aceptar, finalizar) llevan un Idempotency-Key
 * nuevo en cada llamada: así funcionan tanto si el backend lo exige como si todavía lo ignora.
 */

export interface Coordinates {
  latitude: number;
  longitude: number;
}

/** Mismos lugares que frontend/src/lib/places.ts (Resistencia, Chaco). */
export const PLACES = {
  utn: { name: 'UTN FRRe - French 414', location: { latitude: -27.45123, longitude: -58.97905 } },
  terminal: { name: 'Terminal de Ómnibus', location: { latitude: -27.45618, longitude: -59.02245 } },
  hospital: { name: 'Hospital Perrando', location: { latitude: -27.45811, longitude: -58.97568 } }
} as const;

type Envelope<T> = { success: boolean; data: T };

export class ApiClient {
  constructor(
    private readonly request: APIRequestContext,
    private readonly token: string
  ) {}

  /** Inicia sesión con un usuario del seed y devuelve un cliente autenticado. */
  static async login(request: APIRequestContext, email: string): Promise<ApiClient> {
    const res = await request.post('/api/v1/auth/login', { data: { email, password: SEED_PASSWORD } });
    expect(res.status(), `login de ${email}`).toBe(200);
    const body = (await res.json()) as Envelope<{ tokens: { accessToken: string } }>;
    return new ApiClient(request, body.data.tokens.accessToken);
  }

  private headers(idempotent = false): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      ...(idempotent ? { 'Idempotency-Key': randomUUID() } : {})
    };
  }

  private async post<T>(url: string, data: unknown, idempotent = false): Promise<T> {
    const res = await this.request.post(url, { headers: this.headers(idempotent), data: data ?? undefined });
    expect(res.ok(), `POST ${url} → ${res.status()} ${await res.text()}`).toBeTruthy();
    return ((await res.json()) as Envelope<T>).data;
  }

  private async get<T>(url: string): Promise<T> {
    const res = await this.request.get(url, { headers: this.headers() });
    expect(res.ok(), `GET ${url} → ${res.status()}`).toBeTruthy();
    return ((await res.json()) as Envelope<T>).data;
  }

  /** Chofer: se conecta y reporta su ubicación (sin ubicación reciente no recibe ofertas). */
  async goOnlineAt(location: Coordinates): Promise<void> {
    await this.post('/api/v1/driver/online', { isOnline: true });
    await this.post('/api/v1/driver/location', location);
  }

  /** Pasajero: pide un viaje de la UTN a la Terminal. */
  async requestRide(): Promise<{ id: string; status: string }> {
    return this.post(
      '/api/v1/rides',
      {
        originAddress: PLACES.utn.name,
        originLocation: PLACES.utn.location,
        destinationAddress: PLACES.terminal.name,
        destinationLocation: PLACES.terminal.location
      },
      true
    );
  }

  /** Chofer: espera a que le llegue la oferta del viaje (el despacho es asíncrono) y la acepta. */
  async acceptWhenOffered(rideId: string): Promise<void> {
    await expect
      .poll(async () => (await this.get<Array<{ rideId: string }>>('/api/v1/driver/offers')).some(o => o.rideId === rideId), {
        message: 'la oferta del viaje debería llegarle al chofer',
        timeout: 10_000
      })
      .toBe(true);
    await this.post(`/api/v1/rides/${rideId}/accept`, undefined, true);
  }
}
