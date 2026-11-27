import { ChaosMonkey, ChaosTarget } from './chaos.js';
import { TransientDependencyError } from './errors.js';
import { ResiliencePolicy } from './ResiliencePolicy.js';

export interface CallGuard {
  policy?: ResiliencePolicy;
  chaos?: ChaosMonkey;
}

/**
 * Llama a una dependencia HTTP con su política de resiliencia (si hay) y con la falla inyectada (si hay).
 * Sin política (tests unitarios de los adaptadores), solo aplica el timeout de siempre.
 *
 * Los errores de red (fetch rechazado: conexión rechazada, DNS) y la falla inyectada se marcan como TRANSITORIOS
 * para que se reintenten; una respuesta inválida o un 4xx no (reintentar no lo arregla).
 */
export async function guardedCall<T>(
  target: ChaosTarget,
  guard: CallGuard,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const call = async (signal: AbortSignal) => {
    try {
      await guard.chaos?.apply(target, signal);
    } catch (error) {
      throw new TransientDependencyError((error as Error).message, target, { cause: error });
    }
    try {
      return await operation(signal);
    } catch (error) {
      if (error instanceof TypeError) throw new TransientDependencyError(`${target}: error de red (${error.message})`, target, { cause: error });
      throw error;
    }
  };
  return guard.policy ? guard.policy.execute(call) : call(AbortSignal.timeout(timeoutMs));
}

/** Un 5xx (o 429) es transitorio; el resto de los errores HTTP no. */
export function httpError(dependency: string, status: number): Error {
  const message = `${dependency} respondió HTTP ${status}`;
  return status >= 500 || status === 429 ? new TransientDependencyError(message, dependency) : new Error(message);
}
