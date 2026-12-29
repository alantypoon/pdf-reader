/** Validation failures that are worth a targeted field-repair regeneration. */
export class CompulsoryFieldValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompulsoryFieldValidationError";
  }
}

export function isCompulsoryFieldValidationError(error: unknown): boolean {
  return error instanceof CompulsoryFieldValidationError;
}
