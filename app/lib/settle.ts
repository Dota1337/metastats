/** Wartet hoechstens `ms` auf ein Extra, das die Antwort nie aufhalten darf.
 *  undefined = nicht rechtzeitig, gescheitert oder gar nicht angefragt. */
export async function settleWithin<T>(job: Promise<T> | null, ms: number): Promise<T | undefined> {
  if (!job) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([job, late]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
