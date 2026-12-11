// Safe to import in browser code (no database imports).
export const HOLDOUT_CHOICES = [0, 5, 10, 20, 30, 50];
/** How many of these people are held back. Somebody always gets it. */
export const heldOf = (people: number, percent: number): number => Math.max(0, Math.min(people - 1, Math.floor((people * percent) / 100)));
