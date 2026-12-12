// Fuel gauge levels offered in the handover and return dropdowns.
export const FUEL_LEVELS = ['0', '1/8', '2/8', '3/8', '1/2', '5/8', '3/4', '7/8', '100%'] as const;
export const fuelOf = (v: unknown): string => (typeof v === 'string' && (FUEL_LEVELS as readonly string[]).includes(v) ? v : '');
