import { BulkheadFullError } from './errors.js';

export interface BulkheadOptions {
  name: string;
  /** Llamadas simultáneas permitidas a esta dependencia. */
  maxConcurrent: number;
  /** Cuántas pueden esperar turno. 0 = la que no entra se rechaza al instante. */
  maxQueue: number;
}

export interface BulkheadSnapshot {
  name: string;
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueue: number;
  rejected: number;
}

/**
 * Bulkhead (mamparo, Tema 7): limita cuántas llamadas simultáneas puede tener UNA dependencia. Si el proveedor de
 * rutas se pone lento, a lo sumo `maxConcurrent` pedidos quedan esperándolo; el resto se rechaza enseguida y usa el
 * plan B. Así una dependencia lenta no se lleva todos los sockets, la memoria ni el pool del proceso, y lo que no
 * la usa (aceptar, avanzar o finalizar un viaje) sigue respondiendo normal.
 *
 * Es el mismo principio que los compartimentos estancos de un barco: si se inunda uno, no se hunde todo.
 */
export class Bulkhead {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private rejected = 0;

  constructor(private readonly options: BulkheadOptions) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active >= this.options.maxConcurrent) {
      if (this.queue.length >= this.options.maxQueue) {
        this.rejected++;
        throw new BulkheadFullError(this.options.name, this.options.maxConcurrent);
      }
      await new Promise<void>(resolve => this.queue.push(resolve));
    }

    this.active++;
    try {
      return await operation();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  snapshot(): BulkheadSnapshot {
    return {
      name: this.options.name,
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.options.maxConcurrent,
      maxQueue: this.options.maxQueue,
      rejected: this.rejected
    };
  }
}
