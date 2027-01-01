/**
 * Where the server gets "now" when a question is asked.
 *
 * Why it exists. The answer to "what did I spend last month?" depends on the
 * day it is asked. The question bank's expected answers were written for
 * 1 December 2026; asked on any other day, a correct answer fails the check.
 * An eval must change one thing at a time, and the date is one of the things
 * that changes by itself. So an eval run fixes it: SERVER_TODAY=2026-12-01.
 *
 * Why a function that is passed in, and not a changed global Date. Replacing
 * Date for the whole process would also freeze the durations in the log and
 * any timeouts. Only the calendar date the model is told should be fixed, so
 * only the code that needs that date asks this clock. Durations keep using
 * Date.now().
 */
export type Clock = () => Date;

/** The real time. What the server uses unless a date was pinned. */
export const systemClock: Clock = () => new Date();

/**
 * A clock that always says `date` (YYYY-MM-DD), or the real clock when no date
 * is given.
 *
 * The time of day is noon in Lagos (+01:00): far from midnight on both sides,
 * so the date is the same in Lagos and in UTC.
 */
export function createClock(date: string | undefined): Clock {
  if (date === undefined) return systemClock;
  // A new Date each time, so a caller that changes its copy cannot change the clock.
  return () => new Date(`${date}T12:00:00+01:00`);
}
