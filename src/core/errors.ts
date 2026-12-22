/** ドメイン層で発生する想定外状態。握りつぶさず、原因が分かるメッセージを付けて投げる。 */
export class SimulationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimulationError';
  }
}

export function assertDefined<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) {
    throw new SimulationError(`${what} が見つかりません`);
  }
  return value;
}
