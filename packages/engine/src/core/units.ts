/** One basis point as a decimal yield. Yields in the engine are decimals (0.0425 = 4.25%). */
export const BP = 1e-4;

export const toBp = (decimal: number): number => decimal / BP;
export const fromBp = (bp: number): number => bp * BP;
