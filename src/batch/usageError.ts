/** A problem with the command line itself (exit code 2), as opposed to a page that could not be audited. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
