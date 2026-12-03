/** Promise mit Timeout; verwirft das Ergebnis nach `ms` und wirft einen klaren Fehler. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause: unknown) => {
        clearTimeout(timer);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      },
    );
  });
}

export function isTimeoutError(cause: unknown): boolean {
  return cause instanceof Error && /antwortet nicht|Timeout/i.test(cause.message);
}
