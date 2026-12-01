/** An error whose message is safe and actionable to show to the user. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}
export class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}
export function describeError(e: unknown): string {
  if (e instanceof UserError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (/memory|allocation|out of/i.test(msg)) {
    return `Out of memory while processing this artboard (${msg}). Close other heavy tabs/plugins, then re-run with fewer artboards selected. Quality and dimensions were NOT reduced.`;
  }
  return msg;
}
