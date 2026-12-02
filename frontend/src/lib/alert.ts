/**
 * Aviso de viaje nuevo para el chofer: dos tonos cortos y una vibración (en el celular).
 * El navegador solo deja sonar después de una interacción del usuario; el chofer ya tocó "Conectarme", así que
 * en la práctica suena. Si no se puede, no pasa nada: el popup igual aparece.
 */
let context: AudioContext | null = null;

export function playOfferAlert() {
  try {
    navigator.vibrate?.([180, 90, 180]);
  } catch {
    /* sin vibración */
  }
  try {
    context ??= new AudioContext();
    const now = context.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = now + i * 0.16;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
      osc.connect(gain).connect(context.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    }
  } catch {
    /* sin audio */
  }
}
