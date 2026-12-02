import type { ReactNode } from 'react';

/**
 * Pantalla de app de viajes: el mapa ocupa todo y el contenido va en un panel encima.
 * En pantallas anchas el panel flota a la izquierda; en el celular sube desde abajo y tapa el borde del mapa.
 * El mapa recibe `sheetSide` (RideMap) para encuadrar dejando libre el lugar del panel.
 */
export function MapStage({ map, children, footer }: { map: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="relative lg:h-[calc(100dvh-6.5rem)] lg:min-h-[620px]">
        <div className="h-[46vh] min-h-[300px] lg:h-full rounded-3xl overflow-hidden shadow-[0_8px_30px_-12px_rgb(14_39_35/0.35)]">
          {map}
        </div>
        <aside className="relative z-[500] -mt-10 lg:mt-0 lg:absolute lg:top-4 lg:left-4 lg:bottom-4 lg:w-[430px]">
          <div className="animate-sheet-in bg-white rounded-3xl shadow-[0_-4px_24px_-8px_rgb(14_39_35/0.25),0_20px_40px_-20px_rgb(14_39_35/0.35)] lg:h-full lg:overflow-y-auto overscroll-contain px-5 pt-3 pb-6">
            {/* Manija del panel (solo en el celular, como en las apps de viajes). */}
            <div className="lg:hidden mx-auto mb-3 h-1.5 w-11 rounded-full bg-monte-100" aria-hidden />
            <div className="lg:pt-2 space-y-5">{children}</div>
          </div>
        </aside>
      </div>
      {footer}
    </div>
  );
}

/** Separador entre secciones del panel. */
export function SheetDivider() {
  return <hr className="border-0 h-px bg-monte-100 -mx-5" />;
}
